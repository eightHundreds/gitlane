import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const mainSource = fs.readFileSync(path.join(root, 'main.js'), 'utf8');

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

function sampleState(repo = '/tmp/repo') {
  return {
    repo,
    head: 'bbbbbbb',
    branch: 'main',
    detached: false,
    uncommitted: 1,
    maxCommits: 300,
    moreCommitsAvailable: false,
    branches: ['main'],
    remotes: ['origin'],
    commits: [
      {
        hash: '*',
        parents: ['bbbbbbb'],
        author: '*',
        email: '',
        date: 1700000100,
        message: 'Uncommitted Changes (1)',
        uncommittedCount: 1,
        heads: [],
        tags: [],
        remotes: []
      },
      {
        hash: 'bbbbbbb',
        parents: ['aaaaaaa'],
        author: 'Cindy',
        email: 'cindy@example.com',
        date: 1700000000,
        message: 'second commit',
        heads: ['main'],
        tags: [{ name: 'v1', annotated: true }],
        remotes: [{ name: 'origin/main', remote: 'origin' }]
      }
    ],
    layout: { vertices: [], branches: [], laneCount: 1, graphWidth: 32, grid: {}, colours: [] }
  };
}

function sampleApi(repo, pathValue) {
  if (pathValue.startsWith('/api/commits')) return sampleState(repo);
  if (pathValue.startsWith('/api/details')) {
    return {
      hash: 'bbbbbbb',
      parents: [],
      author: 'Cindy',
      email: 'cindy@example.com',
      date: 1700000000,
      committer: 'Cindy',
      committerEmail: 'cindy@example.com',
      committerDate: 1700000000,
      body: 'details',
      fileChanges: [],
      fromHash: null,
      toHash: 'bbbbbbb'
    };
  }
  if (pathValue.startsWith('/api/compare')) return { fromHash: 'aaaaaaa', toHash: 'bbbbbbb', fileChanges: [] };
  if (pathValue.startsWith('/api/diff')) {
    return {
      left: { rev: 'aaaaaaa', path: 'README.md', content: '# repo\n' },
      right: { rev: 'bbbbbbb', path: 'README.md', content: '# repo\nsecond\n' },
      status: 'M'
    };
  }
  if (pathValue.startsWith('/api/file')) return { rev: 'bbbbbbb', path: 'README.md', content: 'file body' };
  return { ok: true };
}

function sessionsResult(sessions) {
  return {
    isError: false,
    content: [{ type: 'text', text: JSON.stringify({ ok: true, sessions }) }]
  };
}

function createHarness(options = {}) {
  const channels = new Map();
  class MockBroadcastChannel {
    constructor(name) {
      this.name = name;
      this.listeners = new Set();
      if (!channels.has(name)) channels.set(name, new Set());
      channels.get(name).add(this);
    }
    addEventListener(type, cb) {
      if (type === 'message') this.listeners.add(cb);
    }
    removeEventListener(type, cb) {
      if (type === 'message') this.listeners.delete(cb);
    }
    postMessage(data) {
      const copy = JSON.parse(JSON.stringify(data));
      for (const channel of channels.get(this.name) || []) {
        if (channel === this) continue;
        for (const listener of channel.listeners) listener({ data: copy });
      }
    }
  }

  let locale = options.locale || 'zh-CN';
  let hostHandler = options.hostHandler || (async () => sessionsResult([]));
  let hostMessageHandler = null;
  let requestHandler = async (request) => {
    if (request && request.kind === 'app-context') {
      return { ok: true, context: { locale, uiLocale: locale } };
    }
    return { ok: false };
  };
  let workerHandler = options.workerHandler || (async (request) => {
    if (request.method === 'gitlane/resolveRepo') return { ok: true, result: { repo: request.params.path } };
    if (request.method === 'gitlane/state') return { ok: true, result: sampleState(request.params.repo) };
    if (request.method === 'gitlane/api') {
      return { ok: true, result: sampleApi(request.params.repo, request.params.path) };
    }
    return { ok: false, errorCode: 'PROTOCOL_ERROR', message: 'unknown method', data: { code: 'UNKNOWN_METHOD' } };
  });

  const hostCalls = [];
  const sent = [];
  const workerCalls = [];
  const taskViewCalls = [];
  let hostHandlerOverride = null;
  let taskViewHandler = options.taskViewHandler || (async (request) => ({
    ok: true,
    sessionId: request && request.sessionId ? request.sessionId : 's1'
  }));

  const cindy = {
    request: async (request) => requestHandler(request),
    onHostMessage: (cb) => { hostMessageHandler = cb; },
    send: (message) => { sent.push(message); },
    taskView: async (request) => {
      taskViewCalls.push(request);
      return taskViewHandler(request);
    },
    node: {
      request: async (request) => {
        workerCalls.push(request);
        return workerHandler(request);
      }
    },
    host: {
      call: async (server, tool, args) => {
        const call = { server, tool, args };
        hostCalls.push(call);
        if (hostHandlerOverride) return hostHandlerOverride(call);
        return hostHandler(call);
      }
    }
  };

  const context = {
    cindy,
    BroadcastChannel: MockBroadcastChannel,
    console,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    structuredClone
  };
  vm.createContext(context);
  vm.runInContext(mainSource, context, { filename: 'main.js' });
  const panel = new MockBroadcastChannel('cindy-plugin-gitlane');
  const panelMessages = [];
  const panelResponses = [];
  panel.addEventListener('message', (event) => {
    panelMessages.push(event.data);
    if (event.data && event.data.type === 'panel-response') panelResponses.push(event.data);
  });

  return {
    cindy,
    sent,
    hostCalls,
    workerCalls,
    taskViewCalls,
    panel,
    panelMessages,
    panelResponses,
    setLocale(value) { locale = value; },
    setHostHandler(handler) { hostHandler = handler; },
    setHostCallHandler(handler) { hostHandlerOverride = handler; },
    setTaskViewHandler(handler) { taskViewHandler = handler; },
    setWorkerHandler(handler) { workerHandler = handler; },
    setRequestHandler(handler) { requestHandler = handler; },
    async hostMessage(message) { await hostMessageHandler(message); await flush(); },
    async panelRequest(message) {
      panel.postMessage({ type: 'panel-request', ...message });
      await flush();
      await flush();
    }
  };
}

async function waitForResponse(harness, reqId, timeoutMs = 1000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const response = harness.panelResponses.find((item) => item.reqId === reqId);
    if (response) return response;
    await flush();
  }
  throw new Error(`no panel response for ${reqId}`);
}

describe('main.js bridge and tool handler', () => {
  let harness;

  beforeEach(() => {
    harness = createHarness();
  });

  it('returns a localized NO_WORKSPACE error when no workspace can be detected', async () => {
    await harness.panelRequest({ reqId: 'api-1', action: 'api', method: 'GET', path: '/api/commits?max=300' });
    const response = await waitForResponse(harness, 'api-1');
    assert.equal(response.ok, false);
    assert.equal(response.code, 'NO_WORKSPACE');
    assert.match(response.message, /未检测到当前工作区/);
    assert.equal(harness.workerCalls.length, 0);
    assert.equal(harness.hostCalls[0].server, 'cindy_helper');
    assert.equal(harness.hostCalls[0].tool, 'list_sessions');
    assert.equal(harness.hostCalls[0].args.device, 'local');
    assert.equal(harness.hostCalls[0].args.limit, 20);
    assert.equal(harness.hostCalls[0].args.order, 'desc');
    assert.equal(harness.hostCalls[0].args.time_field, 'activity');
  });

  it('follows did-session-switched events and routes /api requests to the active repo', async () => {
    await harness.hostMessage({
      type: 'event',
      name: 'did-session-switched',
      data: { sessionId: 's1', workdir: '/tmp/repo' }
    });
    assert.ok(harness.panelMessages.some((message) => message.type === 'workspace-changed'));
    const hostCallsBefore = harness.hostCalls.length;
    await harness.panelRequest({ reqId: 'api-1', action: 'api', method: 'GET', path: '/api/commits?max=300&remotes=1' });
    const response = await waitForResponse(harness, 'api-1');
    assert.equal(response.ok, true);
    assert.equal(response.data.repo, '/tmp/repo');
    assert.equal(harness.hostCalls.length, hostCallsBefore);
    assert.equal(harness.workerCalls[0].method, 'gitlane/resolveRepo');
    assert.equal(harness.workerCalls[0].params.path, '/tmp/repo');
    assert.equal(harness.workerCalls[1].method, 'gitlane/api');
    assert.equal(harness.workerCalls[1].params.repo, '/tmp/repo');
    assert.equal(harness.workerCalls[1].params.method, 'GET');
    assert.equal(harness.workerCalls[1].params.path, '/api/commits?max=300&remotes=1');
  });

  it('falls back to the most recent eligible desktop session workspace', async () => {
    harness.setHostHandler(async () => sessionsResult([
      { id: 'archived', status: 'archived', source: 'desktop', workingDir: '/tmp/old' },
      { id: 'hidden', status: 'active', hiddenAt: '2026-12-16T00:00:00.000Z', source: 'desktop', workingDir: '/tmp/hidden' },
      { id: 'bot', status: 'active', source: 'telegram', workingDir: '/tmp/bot' },
      { id: 'worker', status: 'active', source: 'desktop', orcaRole: 'worker', workingDir: '/tmp/worker' },
      { id: 'active', status: 'active', source: 'desktop', orcaRole: null, workingDir: '/tmp/repo' }
    ]));
    await harness.panelRequest({ reqId: 'api-1', action: 'api', method: 'GET', path: '/api/commits' });
    const response = await waitForResponse(harness, 'api-1');
    assert.equal(response.ok, true);
    assert.equal(response.data.repo, '/tmp/repo');
  });

  it('resolves and caches a task view workspace from its session id', async () => {
    harness.setHostHandler(async () => sessionsResult([
      { id: 's1', status: 'active', source: 'desktop', workingDir: '/tmp/one' },
      { id: 's2', status: 'active', source: 'desktop', workingDir: '/tmp/two' }
    ]));
    await harness.hostMessage({
      type: 'event',
      name: 'did-session-switched',
      data: { sessionId: 's1', workdir: '/tmp/one' }
    });

    await harness.panelRequest({ reqId: 'task-2', sessionId: 's2', action: 'api', method: 'GET', path: '/api/commits' });
    const response = await waitForResponse(harness, 'task-2');
    assert.equal(response.ok, true);
    assert.equal(response.data.repo, '/tmp/two');
    const lookup = harness.hostCalls.find((call) => call.tool === 'list_sessions');
    assert.ok(lookup);
    assert.equal(lookup.args.limit, 100);
    assert.equal(harness.workerCalls[0].method, 'gitlane/resolveRepo');
    assert.equal(harness.workerCalls[0].params.path, '/tmp/two');

    const hostCallsBefore = harness.hostCalls.length;
    await harness.panelRequest({ reqId: 'task-2-again', sessionId: 's2', action: 'api', method: 'GET', path: '/api/commits' });
    const again = await waitForResponse(harness, 'task-2-again');
    assert.equal(again.ok, true);
    assert.equal(harness.hostCalls.length, hostCallsBefore);

    await harness.panelRequest({ reqId: 'active-1', action: 'api', method: 'GET', path: '/api/commits' });
    const active = await waitForResponse(harness, 'active-1');
    assert.equal(active.data.repo, '/tmp/one');
  });

  it('keeps a background task workspace available to its task view without replacing the active one', async () => {
    await harness.hostMessage({
      type: 'event',
      name: 'did-session-switched',
      data: { sessionId: 's1', workdir: '/tmp/repo' }
    });
    await harness.hostMessage({
      type: 'tool-call',
      tool: 'gitlane_overview',
      callId: 'call-background-2',
      args: { session_context: { session_id: 's2', workdir: '/tmp/other', workdir_is_local: true, workdir_is_read_only: false } }
    });
    assert.ok(harness.panelMessages.some((message) => message.type === 'workspace-changed' && message.sessionId === 's2'));
    const hostCallsBefore = harness.hostCalls.length;
    await harness.panelRequest({ reqId: 'task-s2', sessionId: 's2', action: 'api', method: 'GET', path: '/api/commits' });
    const taskResponse = await waitForResponse(harness, 'task-s2');
    assert.equal(taskResponse.ok, true);
    assert.equal(taskResponse.data.repo, '/tmp/other');
    assert.equal(harness.hostCalls.length, hostCallsBefore);

    await harness.panelRequest({ reqId: 'active-s1', action: 'api', method: 'GET', path: '/api/commits' });
    const activeResponse = await waitForResponse(harness, 'active-s1');
    assert.equal(activeResponse.data.repo, '/tmp/repo');
  });

  it('returns a localized NOT_A_REPO error when the active workspace is outside git', async () => {
    await harness.hostMessage({
      type: 'event',
      name: 'did-session-switched',
      data: { sessionId: 's1', workdir: '/tmp/not-a-repo' }
    });
    harness.setWorkerHandler(async (request) => {
      if (request.method === 'gitlane/resolveRepo') {
        return { ok: false, errorCode: 'PROTOCOL_ERROR', message: 'fatal: not a git repository', data: { code: 'NOT_A_REPO' } };
      }
      return { ok: false, errorCode: 'PROTOCOL_ERROR', message: 'unexpected', data: { code: 'UNKNOWN_METHOD' } };
    });
    await harness.panelRequest({ reqId: 'api-1', action: 'api', method: 'GET', path: '/api/commits' });
    const response = await waitForResponse(harness, 'api-1');
    assert.equal(response.ok, false);
    assert.equal(response.code, 'NOT_A_REPO');
    assert.equal(response.message, '当前工作区不是 Git 仓库。');
  });

  it('deduplicates panel retries by reqId and caches the response', async () => {
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    let apiCalls = 0;
    await harness.hostMessage({
      type: 'event',
      name: 'did-session-switched',
      data: { sessionId: 's1', workdir: '/tmp/repo' }
    });
    harness.setWorkerHandler(async (request) => {
      if (request.method === 'gitlane/resolveRepo') return { ok: true, result: { repo: request.params.path } };
      if (request.method === 'gitlane/api') {
        apiCalls += 1;
        await gate;
        return { ok: true, result: sampleState(request.params.repo) };
      }
      return { ok: false, errorCode: 'PROTOCOL_ERROR', message: 'unexpected', data: { code: 'UNKNOWN_METHOD' } };
    });
    const message = { reqId: 'dup-1', action: 'api', method: 'GET', path: '/api/commits' };
    harness.panel.postMessage({ type: 'panel-request', ...message });
    harness.panel.postMessage({ type: 'panel-request', ...message });
    await flush();
    await flush();
    assert.equal(apiCalls, 1);
    release();
    await waitForResponse(harness, 'dup-1');
    const before = harness.panelResponses.length;
    harness.panel.postMessage({ type: 'panel-request', ...message });
    await flush();
    assert.equal(apiCalls, 1);
    assert.equal(harness.panelResponses.length, before + 1);
  });

  it('supports commit details, compare, diff, file and action API routes', async () => {
    await harness.hostMessage({
      type: 'event',
      name: 'did-session-switched',
      data: { sessionId: 's1', workdir: '/tmp/repo' }
    });

    const calls = [
      ['details-1', { action: 'api', method: 'GET', path: '/api/details?hash=bbbbbbb' }],
      ['compare-1', { action: 'api', method: 'GET', path: '/api/compare?from=aaaaaaa&to=bbbbbbb' }],
      ['diff-1', { action: 'api', method: 'GET', path: '/api/diff?status=M&from=aaaaaaa&to=bbbbbbb&oldPath=README.md&newPath=README.md&path=README.md' }],
      ['file-1', { action: 'api', method: 'GET', path: '/api/file?rev=bbbbbbb&path=README.md' }],
      ['action-1', { action: 'api', method: 'POST', path: '/api/action', body: { action: 'createBranch', name: 'feature', commitHash: 'bbbbbbb' } }]
    ];
    for (const [reqId, message] of calls) {
      await harness.panelRequest({ reqId, ...message });
      const response = await waitForResponse(harness, reqId);
      assert.equal(response.ok, true, `${reqId} should succeed`);
    }
    const apiCalls = harness.workerCalls.filter((call) => call.method === 'gitlane/api');
    assert.equal(apiCalls.length, calls.length);
    const post = apiCalls[4].params;
    assert.equal(post.method, 'POST');
    assert.equal(post.path, '/api/action');
    assert.equal(post.body.action, 'createBranch');
    assert.equal(post.body.name, 'feature');
  });

  it('handles gitlane_overview using session_context workdir and updates the panel workspace', async () => {
    await harness.hostMessage({
      type: 'tool-call',
      tool: 'gitlane_overview',
      callId: 'call-1',
      args: { session_context: { session_id: 's1', workdir: '/tmp/repo', workdir_is_local: true, workdir_is_read_only: false } }
    });
    assert.equal(harness.sent.length, 1);
    const result = harness.sent[0];
    assert.equal(result.type, 'tool-result');
    assert.equal(result.callId, 'call-1');
    assert.equal(result.ok, true);
    assert.equal(result.result.repo, '/tmp/repo');
    assert.equal(result.result.branch, 'main');
    assert.equal(result.result.commits[0].subject, 'Uncommitted Changes (1)');
    assert.deepEqual(result.result.commits[1].refs.tags, ['v1']);
    assert.ok(harness.panelMessages.some((message) => message.type === 'workspace-changed'));

    const hostCallsBefore = harness.hostCalls.length;
    await harness.panelRequest({ reqId: 'api-1', action: 'api', method: 'GET', path: '/api/commits' });
    const response = await waitForResponse(harness, 'api-1');
    assert.equal(response.data.repo, '/tmp/repo');
    assert.equal(harness.hostCalls.length, hostCallsBefore);
  });

  it('does not let a background task tool call replace the focused panel workspace', async () => {
    await harness.hostMessage({
      type: 'event',
      name: 'did-session-switched',
      data: { sessionId: 's1', workdir: '/tmp/repo' }
    });
    await harness.hostMessage({
      type: 'tool-call',
      tool: 'gitlane_overview',
      callId: 'call-background',
      args: { session_context: { session_id: 's2', workdir: '/tmp/other', workdir_is_local: true, workdir_is_read_only: false } }
    });
    assert.equal(harness.sent[0].ok, true);
    assert.equal(harness.sent[0].result.repo, '/tmp/other');
    await harness.panelRequest({ reqId: 'api-1', action: 'api', method: 'GET', path: '/api/commits' });
    const response = await waitForResponse(harness, 'api-1');
    assert.equal(response.data.repo, '/tmp/repo');
  });

  it('rejects remote session workdirs instead of reading them as local paths', async () => {
    await harness.hostMessage({
      type: 'tool-call',
      tool: 'gitlane_overview',
      callId: 'call-remote',
      args: { session_context: { session_id: 's1', workdir: '/remote/repo', workdir_is_local: false, workdir_is_read_only: false } }
    });
    assert.equal(harness.sent[0].ok, false);
    assert.equal(harness.sent[0].errorCode, 'REMOTE_WORKSPACE');
    assert.match(harness.sent[0].message, /另一台电脑/);

    await harness.panelRequest({ reqId: 'api-1', action: 'api', method: 'GET', path: '/api/commits' });
    const response = await waitForResponse(harness, 'api-1');
    assert.equal(response.ok, false);
    assert.equal(response.code, 'REMOTE_WORKSPACE');
    assert.match(response.message, /另一台电脑/);
  });

  it('returns a tool error when no workspace repository is available', async () => {
    await harness.hostMessage({ type: 'tool-call', tool: 'gitlane_overview', callId: 'call-2', args: {} });
    assert.equal(harness.sent[0].ok, false);
    assert.equal(harness.sent[0].errorCode, 'NO_WORKSPACE');
    assert.match(harness.sent[0].message, /未检测到当前工作区/);
  });

  it('opens the current task tab from a task menu or header contribution', async () => {
    await harness.hostMessage({
      type: 'tool-call',
      tool: 'gitlane_open',
      callId: 'open-1',
      args: { cindy_ui: { sessionId: 'task-42' } }
    });
    assert.equal(harness.taskViewCalls.length, 1);
    assert.equal(harness.taskViewCalls[0].sessionId, 'task-42');
    assert.equal(harness.sent[0].ok, true);
    assert.equal(harness.sent[0].result.opened, true);
    assert.equal(harness.sent[0].result.sessionId, 'task-42');

    await harness.hostMessage({
      type: 'tool-call',
      tool: 'gitlane_open',
      callId: 'open-2',
      args: {}
    });
    assert.equal(harness.taskViewCalls[1].sessionId, undefined);
    assert.equal(harness.sent[1].ok, true);
  });

  it('reports a localized tool error when the task tab cannot be opened', async () => {
    harness.setTaskViewHandler(async () => ({
      ok: false,
      errorCode: 'HOST_NOT_READY',
      message: '当前没有任务可承载任务页'
    }));
    await harness.hostMessage({
      type: 'tool-call',
      tool: 'gitlane_open',
      callId: 'open-fail',
      args: { cindy_ui: { sessionId: 'task-42' } }
    });
    assert.equal(harness.sent[0].ok, false);
    assert.equal(harness.sent[0].errorCode, 'HOST_NOT_READY');
    assert.match(harness.sent[0].message, /当前没有任务/);
  });

  it('follows host language changes and tells the panel', async () => {
    harness.setLocale('en');
    await harness.hostMessage({ type: 'host-context-changed', context: { locale: 'en', uiLocale: 'en' } });
    await harness.hostMessage({ type: 'tool-call', tool: 'gitlane_overview', callId: 'call-3', args: {} });
    assert.match(harness.sent[0].message, /No active workspace detected/);
    const message = harness.panelMessages.find((item) => item.type === 'host-context-changed');
    assert.ok(message);
    assert.equal(message.context.locale, 'en');
    assert.equal(message.context.uiLocale, 'en');
  });
});
