'use strict';

const readline = require('node:readline');
const {
  GitError,
  resolveRepo,
  getState,
  getCommitDetails,
  getFileDiff
} = require('./git.cjs');
const { handleApi } = require('./api.cjs');

function reply(message) {
  process.stdout.write(JSON.stringify(message) + '\n');
}

function truncateMessage(message) {
  const text = String(message || 'Gitlane worker error');
  return text.length > 2000 ? text.slice(0, 2000) + '…' : text;
}

function fail(id, error) {
  const code = error && typeof error.code === 'string' ? error.code : 'GIT_FAILED';
  const message = truncateMessage(error && error.message ? error.message : error);
  reply({
    jsonrpc: '2.0',
    id,
    error: { code: -32000, message, data: { code } }
  });
}

function asParams(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

async function handleRequest(request) {
  const method = request.method;
  const params = asParams(request.params);
  if (method === 'gitlane/ping') return { ok: true };
  if (method === 'gitlane/resolveRepo') {
    const repo = await resolveRepo(params.path);
    return { repo };
  }
  if (method === 'gitlane/state') {
    return getState(params.repo, {
      maxCommits: params.maxCommits,
      branch: params.branch
    });
  }
  if (method === 'gitlane/details') {
    const repo = await resolveRepo(params.repo);
    return getCommitDetails(repo, params.hash);
  }
  if (method === 'gitlane/diff') {
    const repo = await resolveRepo(params.repo);
    return getFileDiff(repo, params);
  }
  if (method === 'gitlane/api') {
    const repo = await resolveRepo(params.repo);
    return handleApi(repo, params.method, params.path, params.body);
  }
  throw new GitError('UNKNOWN_METHOD', `Unknown Gitlane method: ${String(method)}`);
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });

rl.on('line', (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let request;
  try {
    request = JSON.parse(trimmed);
  } catch {
    reply({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Invalid JSON' } });
    return;
  }
  if (!request || typeof request !== 'object' || typeof request.method !== 'string') {
    reply({ jsonrpc: '2.0', id: request && request.id !== undefined ? request.id : null, error: { code: -32600, message: 'Invalid Request' } });
    return;
  }
  if (request.id === undefined) return;
  handleRequest(request).then(
    (result) => reply({ jsonrpc: '2.0', id: request.id, result }),
    (error) => fail(request.id, error)
  );
});

rl.on('close', () => {
  process.exitCode = 0;
});

process.on('uncaughtException', (error) => {
  process.stderr.write(`gitlane worker uncaught: ${error && error.stack ? error.stack : String(error)}\n`);
});

process.on('unhandledRejection', (error) => {
  process.stderr.write(`gitlane worker unhandled: ${error && error.stack ? error.stack : String(error)}\n`);
});
