import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const execFileAsync = promisify(execFile);
const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const repoRoot = path.resolve(packageRoot, '../..');
const goBin = path.join(repoRoot, 'packages/gitlane/bin/gitlane');
const workerEntry = path.join(repoRoot, 'packages/cindy-plugin/node/worker.cjs');

function shape(value) {
  if (Array.isArray(value)) return value.length ? [shape(value[0])] : ['array'];
  if (value && typeof value === 'object') {
    const out = {};
    for (const key of Object.keys(value).sort()) out[key] = shape(value[key]);
    return out;
  }
  return value === null ? 'null' : typeof value;
}

function startWorker(entry) {
  const child = spawn(process.execPath, [entry], { stdio: ['pipe', 'pipe', 'pipe'] });
  let nextId = 1;
  let buffer = '';
  const pending = new Map();
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    buffer += chunk;
    let newline;
    while ((newline = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, newline);
      buffer = buffer.slice(newline + 1);
      const message = JSON.parse(line);
      const pendingCall = pending.get(message.id);
      pending.delete(message.id);
      if (!pendingCall) continue;
      if (message.error) {
        const error = new Error(message.error.message || 'worker error');
        error.code = message.error.data && message.error.data.code;
        pendingCall.reject(error);
      } else {
        pendingCall.resolve(message.result);
      }
    }
  });
  child.once('exit', (code, signal) => {
    for (const { reject } of pending.values()) reject(new Error(`worker exited (${code ?? 'null'}, ${signal ?? 'none'})`));
    pending.clear();
  });
  return {
    request(method, params = {}) {
      const id = nextId++;
      return new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject });
        child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
      });
    },
    async close() {
      if (child.exitCode !== null || child.signalCode !== null) return;
      await new Promise((resolve) => {
        const timer = setTimeout(() => {
          try { child.kill('SIGKILL'); } catch { /* ignore */ }
          resolve();
        }, 1000);
        child.once('exit', () => { clearTimeout(timer); resolve(); });
        try { child.stdin.end(); } catch { /* ignore */ }
        try { child.kill('SIGTERM'); } catch { /* ignore */ }
      });
    }
  };
}

async function createFixture() {
  const repo = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'gitlane-protocol-')));
  const git = async (args) => (await execFileAsync('git', args, { cwd: repo })).stdout.trim();
  await git(['init']);
  await git(['symbolic-ref', 'HEAD', 'refs/heads/main']);
  await git(['config', 'user.name', 'Protocol Test']);
  await git(['config', 'user.email', 'protocol@example.com']);
  await git(['config', 'commit.gpgsign', 'false']);
  await git(['config', 'tag.gpgsign', 'false']);
  await fs.writeFile(path.join(repo, 'README.md'), '# one\n');
  await git(['add', 'README.md']);
  await git(['commit', '-m', 'initial']);
  await fs.writeFile(path.join(repo, 'README.md'), '# two\n');
  await git(['add', 'README.md']);
  await git(['commit', '-m', 'second']);
  await git(['tag', '-a', 'v1', '-m', 'version 1']);
  await fs.writeFile(path.join(repo, 'README.md'), '# dirty\n');
  return repo;
}

async function startGoServer(repo) {
  const child = spawn(goBin, ['--json', '--no-open', '--port', '0', repo], { stdio: ['ignore', 'pipe', 'pipe'] });
  let stderr = '';
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk) => { stderr += chunk; });
  const info = await new Promise((resolve, reject) => {
    let buffer = '';
    const timer = setTimeout(() => reject(new Error(`Go server did not start: ${stderr}`)), 5000);
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      buffer += chunk;
      const newline = buffer.indexOf('\n');
      if (newline < 0) return;
      clearTimeout(timer);
      try { resolve(JSON.parse(buffer.slice(0, newline))); } catch (error) { reject(error); }
    });
    child.once('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`Go server exited (${code ?? 'null'}): ${stderr}`));
    });
  });
  return {
    baseUrl: info.url.replace(/\/$/, ''),
    csrfToken: info.csrfToken,
    async close() {
      if (child.exitCode !== null || child.signalCode !== null) return;
      await new Promise((resolve) => {
        const timer = setTimeout(() => {
          try { child.kill('SIGKILL'); } catch { /* ignore */ }
          resolve();
        }, 1000);
        child.once('exit', () => { clearTimeout(timer); resolve(); });
        try { child.kill('SIGTERM'); } catch { /* ignore */ }
      });
    }
  };
}

describe('protocol parity between Go kernel and Cindy Node backend', () => {
  it('returns the same response shapes for every GET API route', async (t) => {
    const hasGoBinary = await fs.access(goBin).then(() => true, () => false);
    if (!hasGoBinary) {
      t.skip('Go binary is not built yet; run npm test --workspace=gitlane first');
      return;
    }

    const repo = await createFixture();
    const goServer = await startGoServer(repo);
    const worker = startWorker(workerEntry);
    try {
      const goGet = async (pathname) => {
        const response = await fetch(goServer.baseUrl + pathname);
        const data = await response.json();
        assert.equal(response.ok, true, `${pathname} failed: ${JSON.stringify(data)}`);
        return data;
      };
      const nodeGet = (pathname) => worker.request('gitlane/api', { repo, method: 'GET', path: pathname });

      const commits = await goGet('/api/commits?max=10');
      const second = commits.commits.find((commit) => commit.message === 'second');
      const initial = commits.commits.find((commit) => commit.message === 'initial');
      assert.ok(second && initial);

      const query = [
        '/api/health',
        '/api/commits?max=10',
        `/api/details?hash=${second.hash}`,
        `/api/compare?from=${initial.hash}&to=${second.hash}`,
        '/api/tag?name=v1',
        `/api/file?rev=${second.hash}&path=README.md`,
        `/api/diff?status=M&from=${initial.hash}&to=${second.hash}&oldPath=README.md&newPath=README.md&path=README.md`
      ];
      for (const pathname of query) {
        const goData = await goGet(pathname);
        const nodeData = await nodeGet(pathname);
        assert.deepEqual(shape(nodeData), shape(goData), `response shape drifted for ${pathname}`);
      }

      const goAction = await fetch(goServer.baseUrl + '/api/action', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Gitlane-Token': goServer.csrfToken },
        body: JSON.stringify({ action: 'createBranch', name: 'protocol-test', commitHash: second.hash, checkout: false })
      });
      assert.equal(goAction.ok, true);
      const goActionData = await goAction.json();
      const nodeActionData = await worker.request('gitlane/api', {
        repo,
        method: 'POST',
        path: '/api/action',
        body: { action: 'createBranch', name: 'protocol-node-test', commitHash: second.hash, checkout: false }
      });
      assert.deepEqual(shape(nodeActionData), shape(goActionData), 'POST /api/action response shape drifted');
    } finally {
      await worker.close();
      await goServer.close();
      await fs.rm(repo, { recursive: true, force: true });
    }
  });
});
