import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';

const execFileAsync = promisify(execFile);
export const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export async function git(repo, args) {
  const { stdout } = await execFileAsync('git', args, {
    cwd: repo,
    encoding: 'utf8',
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' }
  });
  return stdout.replace(/\n$/, '');
}

export async function createRepo(name = 'repo', branch = 'main') {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), `gitlane-cindy-${name}-`)));
  await git(dir, ['init']);
  await git(dir, ['symbolic-ref', 'HEAD', `refs/heads/${branch}`]);
  await git(dir, ['config', 'user.name', 'Gitlane Test']);
  await git(dir, ['config', 'user.email', 'gitlane@example.com']);
  await git(dir, ['config', 'commit.gpgsign', 'false']);
  await git(dir, ['config', 'tag.gpgsign', 'false']);
  await fs.writeFile(path.join(dir, 'README.md'), `# ${name}\n`);
  await git(dir, ['add', 'README.md']);
  await git(dir, ['commit', '-m', `initial commit for ${name}`]);
  return dir;
}

export async function removeRepo(repo) {
  if (repo) await fs.rm(repo, { recursive: true, force: true });
}

export class WorkerClient {
  constructor() {
    this.child = spawn(process.execPath, [path.join(root, 'node', 'worker.cjs')], {
      stdio: ['pipe', 'pipe', 'pipe']
    });
    this.pending = new Map();
    this.stderr = '';
    this.nextId = 1;
    this.child.stderr.setEncoding('utf8');
    this.child.stderr.on('data', (chunk) => { this.stderr += chunk; });
    const rl = readline.createInterface({ input: this.child.stdout });
    rl.on('line', (line) => {
      let message;
      try { message = JSON.parse(line); } catch (error) {
        for (const { reject } of this.pending.values()) reject(new Error(`invalid worker stdout: ${line}`));
        this.pending.clear();
        return;
      }
      const pending = this.pending.get(message.id);
      if (!pending) return;
      this.pending.delete(message.id);
      if (message.error) {
        const error = new Error(message.error.message || 'worker error');
        error.code = message.error.data && message.error.data.code;
        error.rpcCode = message.error.code;
        pending.reject(error);
      } else {
        pending.resolve(message.result);
      }
    });
    this.child.once('exit', (code, signal) => {
      for (const { reject } of this.pending.values()) {
        reject(new Error(`worker exited (${code ?? 'null'}, ${signal ?? 'none'})`));
      }
      this.pending.clear();
    });
  }

  request(method, params = {}) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    });
  }

  async close() {
    if (this.child.exitCode !== null || this.child.signalCode !== null) return;
    await new Promise((resolve) => {
      const timer = setTimeout(() => {
        try { this.child.kill('SIGKILL'); } catch { /* ignore */ }
        resolve();
      }, 1000);
      this.child.once('exit', () => { clearTimeout(timer); resolve(); });
      try { this.child.stdin.end(); } catch { /* ignore */ }
      try { this.child.kill('SIGTERM'); } catch { /* ignore */ }
    });
  }
}
