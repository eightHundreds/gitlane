'use strict';

const CHANNEL = 'cindy-plugin-gitlane';
const MAX_TOOL_COMMITS = 50;
const DEFAULT_TOOL_COMMITS = 20;
const NODE_TIMEOUT_MS = 30000;
const REQUEST_CACHE_LIMIT = 160;
const REQUEST_CACHE_TTL_MS = 60000;
const RECENT_SESSIONS_LIMIT = 20;
const SESSION_LOOKUP_LIMIT = 100;

const runtimeStrings = {
  'zh-CN': {
    noWorkspace: '未检测到当前工作区。请打开一个关联本地工作目录的任务，然后重试。',
    noWorkspaceTool: '未检测到当前工作区。请打开一个任务，或传入 repoPath。',
    notARepo: '当前工作区不是 Git 仓库。',
    remoteWorkspace: '当前工作区在另一台电脑上，这个页签只能读取本机 Git 仓库。',
    workspaceUnavailable: '暂时无法检测当前工作区。请确认当前任务已在 Cindy 中打开，然后重试。',
    gitFailed: '读取 Git 仓库失败。',
    nodeFailed: 'Git 工作进程调用失败。',
    invalidArgs: '参数无效。',
    unknownAction: '未知的页签动作：',
    invalidRev: '提交或分支不存在。',
    branchNotFound: '找不到这个分支。',
    openUnsupported: '当前 Cindy 版本不支持打开任务页签，请更新 Cindy 后重试。',
    openFailed: '打开 Gitlane 页签失败。'
  },
  en: {
    noWorkspace: 'No active workspace detected. Open a task with a local workspace, then try again.',
    noWorkspaceTool: 'No active workspace detected. Open a task, or pass repoPath.',
    notARepo: 'The current workspace is not a Git repository.',
    remoteWorkspace: 'The active workspace is on another computer. This tab can only read local Git repositories.',
    workspaceUnavailable: 'Could not detect the current workspace. Make sure a task is open in Cindy, then try again.',
    gitFailed: 'Could not read the Git repository.',
    nodeFailed: 'The bundled Git worker call failed.',
    invalidArgs: 'Invalid arguments.',
    unknownAction: 'Unknown tab action: ',
    invalidRev: 'The commit or branch does not exist.',
    branchNotFound: 'That branch could not be found.',
    openUnsupported: 'This Cindy version cannot open task tabs. Update Cindy and try again.',
    openFailed: 'Could not open the Gitlane tab.'
  }
};

let runtime = runtimeStrings.en;
let localeLoadSeq = 0;

class PluginError extends Error {
  constructor(code, message) {
    super(message || code);
    this.name = 'PluginError';
    this.code = code || 'GITLANE_FAILED';
  }
}

async function loadRuntimeLocale() {
  const seq = localeLoadSeq += 1;
  try {
    const response = await cindy.request({ kind: 'app-context' });
    if (seq !== localeLoadSeq) return;
    const context = (response && response.context) || {};
    const locale = context.uiLocale || context.locale;
    runtime = runtimeStrings[locale] || runtimeStrings.en;
  } catch {
    if (seq !== localeLoadSeq) return;
    runtime = runtimeStrings.en;
  }
}

function applyHostContext(context) {
  const ctx = context || {};
  const locale = ctx.uiLocale || ctx.locale;
  runtime = runtimeStrings[locale] || runtimeStrings.en;
}

const channel = new BroadcastChannel(CHANNEL);

const sessionWorkspaces = new Map();
const sessionRepos = new Map();
let activeSessionId = '';
let activeWorkdir = '';
let activeWorkspaceError = '';
let activeRepo = '';

function notifyWorkspaceChanged(sessionId) {
  try {
    const message = { type: 'workspace-changed' };
    if (sessionId) message.sessionId = sessionId;
    channel.postMessage(message);
  } catch {
    /* The panel may be closed while the workspace changes. */
  }
}

function workspaceErrorResult(code) {
  const normalized = code || 'NO_WORKSPACE';
  if (normalized === 'REMOTE_WORKSPACE') {
    return { ok: false, code: normalized, message: runtime.remoteWorkspace };
  }
  if (normalized === 'NO_WORKSPACE') {
    return { ok: false, code: normalized, message: runtime.noWorkspace };
  }
  return { ok: false, code: normalized, message: runtime.workspaceUnavailable };
}

function setSessionWorkspaceState(sessionId, state) {
  if (!sessionId) return false;
  const previous = sessionWorkspaces.get(sessionId);
  const changed = !previous || previous.workdir !== state.workdir || previous.error !== state.error;
  if (changed) {
    sessionWorkspaces.set(sessionId, state);
    sessionRepos.delete(sessionId);
  }
  return changed;
}

function applyActiveWorkspace(sessionId, workdir) {
  const nextSessionId = typeof sessionId === 'string' ? sessionId : '';
  const nextWorkdir = typeof workdir === 'string' ? workdir.trim() : '';
  const activeChanged = nextSessionId !== activeSessionId || nextWorkdir !== activeWorkdir || activeWorkspaceError !== '';
  activeSessionId = nextSessionId;
  activeWorkdir = nextWorkdir;
  activeWorkspaceError = '';
  if (activeChanged) {
    activeRepo = '';
  }
  let sessionChanged = false;
  if (nextSessionId && nextWorkdir) {
    sessionChanged = setSessionWorkspaceState(nextSessionId, { workdir: nextWorkdir });
  } else if (nextSessionId) {
    sessionChanged = sessionWorkspaces.delete(nextSessionId);
    sessionRepos.delete(nextSessionId);
  }
  if (activeChanged || sessionChanged) notifyWorkspaceChanged(nextSessionId);
}

function applyWorkspaceError(code, sessionId) {
  const nextSessionId = typeof sessionId === 'string' ? sessionId : activeSessionId;
  const nextCode = code || 'WORKSPACE_UNAVAILABLE';
  const activeChanged = nextSessionId !== activeSessionId || activeWorkdir !== '' || activeWorkspaceError !== nextCode;
  activeSessionId = nextSessionId;
  activeWorkdir = '';
  activeWorkspaceError = nextCode;
  if (activeChanged) {
    activeRepo = '';
  }
  const sessionChanged = nextSessionId ? setSessionWorkspaceState(nextSessionId, { error: nextCode }) : false;
  if (activeChanged || sessionChanged) notifyWorkspaceChanged(nextSessionId);
}

function clearActiveWorkspace(sessionId) {
  if (sessionId) {
    sessionWorkspaces.delete(sessionId);
    sessionRepos.delete(sessionId);
  }
  if (sessionId && activeSessionId && sessionId !== activeSessionId) return;
  const changed = activeSessionId !== '' || activeWorkdir !== '' || activeWorkspaceError !== '' || activeRepo !== '';
  activeSessionId = '';
  activeWorkdir = '';
  activeWorkspaceError = '';
  activeRepo = '';
  if (changed) notifyWorkspaceChanged(sessionId);
}

async function nodeRequest(method, params, timeoutMs) {
  let response;
  try {
    response = await cindy.node.request({
      method,
      params: params || {},
      timeoutMs: Math.min(Math.max(Math.round(timeoutMs || NODE_TIMEOUT_MS), 1000), 120000)
    });
  } catch (error) {
    throw new PluginError('NODE_FAILED', runtime.nodeFailed + (error && error.message ? ' ' + error.message : ''));
  }
  if (!response || response.ok === false) {
    const code = (response && response.data && response.data.code) || (response && response.errorCode) || 'NODE_FAILED';
    const rawMessage = response && response.message ? response.message : runtime.nodeFailed;
    throw new PluginError(code, localizeGitError(code, rawMessage));
  }
  return response.result;
}

function localizeGitError(code, message) {
  if (code === 'NOT_A_REPO') return runtime.notARepo;
  if (code === 'INVALID_REV') return runtime.invalidRev;
  if (code === 'BRANCH_NOT_FOUND') return runtime.branchNotFound;
  if (code === 'INVALID_ARGS') return runtime.invalidArgs;
  return message || runtime.gitFailed;
}

function clampInt(value, min, max, fallback) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(min, Math.min(max, Math.trunc(parsed)));
}

async function resolveRepoPath(inputPath) {
  const result = await nodeRequest('gitlane/resolveRepo', { path: inputPath });
  if (!result || typeof result.repo !== 'string' || !result.repo) {
    throw new PluginError('NOT_A_REPO', runtime.notARepo);
  }
  return result.repo;
}

async function callHostTool(server, tool, args) {
  if (!cindy.host || typeof cindy.host.call !== 'function') {
    return { ok: false, code: 'UNSUPPORTED' };
  }
  let raw;
  try {
    raw = await cindy.host.call(server, tool, args || {});
  } catch (error) {
    return { ok: false, code: error && error.code ? error.code : 'HOST_FAILED' };
  }
  let payload = raw;
  if (raw && typeof raw === 'object' && Array.isArray(raw.content)) {
    const textItem = raw.content.find((item) => item && item.type === 'text' && typeof item.text === 'string');
    if (!textItem) return { ok: false, code: 'INVALID_RESPONSE' };
    try {
      payload = JSON.parse(textItem.text);
    } catch {
      return { ok: false, code: 'INVALID_RESPONSE' };
    }
  }
  if (raw && raw.isError) {
    return { ok: false, code: payload && payload.errorCode ? payload.errorCode : 'HOST_TOOL_ERROR' };
  }
  if (!payload || typeof payload !== 'object' || payload.ok === false) {
    return { ok: false, code: payload && payload.errorCode ? payload.errorCode : 'HOST_TOOL_ERROR' };
  }
  return { ok: true, data: payload };
}

function isDesktopTaskSession(session) {
  if (!session || typeof session !== 'object') return false;
  if (session.status && session.status !== 'active') return false;
  if (session.hiddenAt) return false;
  const source = session.source;
  if (source && source !== 'desktop' && source !== 'shared' && source !== 'plugin') return false;
  if (session.orcaRole && session.orcaRole !== 'lead') return false;
  return true;
}

async function detectActiveWorkspace() {
  if (activeWorkspaceError) return workspaceErrorResult(activeWorkspaceError);
  if (activeWorkdir) {
    return { ok: true, workdir: activeWorkdir, sessionId: activeSessionId };
  }
  const listed = await listSessions(RECENT_SESSIONS_LIMIT);
  if (!listed.ok) return listed;
  const sessions = listed.sessions;
  if (activeSessionId) {
    const current = sessions.find((session) => session && session.id === activeSessionId);
    if (current && isDesktopTaskSession(current)) {
      const workdir = typeof current.workingDir === 'string' ? current.workingDir.trim() : '';
      if (!workdir) return { ok: false, code: 'NO_WORKSPACE', message: runtime.noWorkspace };
      activeWorkdir = workdir;
      setSessionWorkspaceState(activeSessionId, { workdir });
      return { ok: true, workdir, sessionId: activeSessionId };
    }
  }
  const candidate = sessions.find(isDesktopTaskSession);
  if (!candidate) return { ok: false, code: 'NO_WORKSPACE', message: runtime.noWorkspace };
  const workdir = typeof candidate.workingDir === 'string' ? candidate.workingDir.trim() : '';
  if (!workdir) return { ok: false, code: 'NO_WORKSPACE', message: runtime.noWorkspace };
  activeSessionId = typeof candidate.id === 'string' ? candidate.id : '';
  activeWorkdir = workdir;
  setSessionWorkspaceState(activeSessionId, { workdir });
  return { ok: true, workdir, sessionId: activeSessionId };
}

async function listSessions(limit) {
  const listed = await callHostTool('cindy_helper', 'list_sessions', {
    device: 'local',
    limit,
    order: 'desc',
    time_field: 'activity'
  });
  if (!listed.ok) {
    const code = listed.code === 'UNSUPPORTED' ? 'WORKSPACE_UNSUPPORTED' : 'WORKSPACE_UNAVAILABLE';
    return { ok: false, code, message: runtime.workspaceUnavailable };
  }
  return { ok: true, sessions: Array.isArray(listed.data.sessions) ? listed.data.sessions : [] };
}

async function resolveSessionWorkspace(sessionId) {
  const sid = typeof sessionId === 'string' ? sessionId : '';
  if (!sid) return detectActiveWorkspace();
  if (sid === activeSessionId) {
    if (activeWorkspaceError) return workspaceErrorResult(activeWorkspaceError);
    if (activeWorkdir) return { ok: true, workdir: activeWorkdir, sessionId: sid };
  }
  const cached = sessionWorkspaces.get(sid);
  if (cached) {
    if (cached.error) return workspaceErrorResult(cached.error);
    if (cached.workdir) return { ok: true, workdir: cached.workdir, sessionId: sid };
  }
  const listed = await listSessions(SESSION_LOOKUP_LIMIT);
  if (!listed.ok) return listed;
  const session = listed.sessions.find((item) => item && item.id === sid);
  if (!session) return { ok: false, code: 'NO_WORKSPACE', message: runtime.noWorkspace };
  if (session.status && session.status !== 'active') {
    return { ok: false, code: 'NO_WORKSPACE', message: runtime.noWorkspace };
  }
  if (session.hiddenAt) return { ok: false, code: 'NO_WORKSPACE', message: runtime.noWorkspace };
  const workdir = typeof session.workingDir === 'string' ? session.workingDir.trim() : '';
  if (!workdir) return { ok: false, code: 'NO_WORKSPACE', message: runtime.noWorkspace };
  setSessionWorkspaceState(sid, { workdir });
  return { ok: true, workdir, sessionId: sid };
}

async function currentRepo(sessionId) {
  const sid = typeof sessionId === 'string' ? sessionId : '';
  if (sid) {
    const cached = sessionRepos.get(sid);
    if (cached) return cached;
    const workspace = await resolveSessionWorkspace(sid);
    if (!workspace.ok) throw new PluginError(workspace.code, workspace.message);
    const repo = await resolveRepoPath(workspace.workdir);
    sessionRepos.set(sid, repo);
    return repo;
  }
  if (activeRepo) return activeRepo;
  const workspace = await detectActiveWorkspace();
  if (!workspace.ok) throw new PluginError(workspace.code, workspace.message);
  const repo = await resolveRepoPath(workspace.workdir);
  activeRepo = repo;
  return repo;
}

async function panelApi(message) {
  const sessionId = typeof message.sessionId === 'string' && message.sessionId.length <= 256 ? message.sessionId : '';
  const repo = await currentRepo(sessionId);
  const method = typeof message.method === 'string' && message.method ? message.method.toUpperCase() : 'GET';
  const path = typeof message.path === 'string' && message.path ? message.path : '/api/commits';
  const body = message.body && typeof message.body === 'object' ? message.body : {};
  return nodeRequest('gitlane/api', { repo, method, path, body }, 120000);
}

async function handlePanelRequest(message) {
  const action = message.action;
  if (action === 'api') return panelApi(message);
  throw new PluginError('UNKNOWN_ACTION', runtime.unknownAction + String(action));
}

const panelRequests = new Map();

function trimPanelRequests() {
  const now = Date.now();
  for (const [reqId, entry] of panelRequests) {
    if (panelRequests.size <= REQUEST_CACHE_LIMIT) break;
    if (entry.response && now - entry.at > REQUEST_CACHE_TTL_MS) panelRequests.delete(reqId);
  }
  while (panelRequests.size > REQUEST_CACHE_LIMIT) {
    const oldest = panelRequests.keys().next().value;
    if (oldest === undefined) break;
    panelRequests.delete(oldest);
  }
}

function sendPanelResponse(response) {
  try {
    channel.postMessage(response);
  } catch {
    /* The panel may have closed between request and response. */
  }
}

channel.addEventListener('message', function (event) {
  const message = event.data;
  if (!message || message.type !== 'panel-request') return;
  const reqId = typeof message.reqId === 'string' ? message.reqId : '';
  if (!reqId || reqId.length > 160) return;
  const cached = panelRequests.get(reqId);
  if (cached) {
    if (cached.response) sendPanelResponse(cached.response);
    return;
  }
  const entry = { promise: null, response: null, at: Date.now() };
  entry.promise = handlePanelRequest(message).then(
    (data) => ({ type: 'panel-response', reqId, ok: true, data }),
    (error) => ({
      type: 'panel-response',
      reqId,
      ok: false,
      code: error && error.code ? error.code : 'GITLANE_FAILED',
      message: error && error.message ? error.message : runtime.gitFailed
    })
  );
  panelRequests.set(reqId, entry);
  entry.promise.then((response) => {
    entry.response = response;
    entry.at = Date.now();
    trimPanelRequests();
    sendPanelResponse(response);
  });
});

function summarizeCommits(commits) {
  return commits.map((commit) => ({
    hash: commit.hash,
    shortHash: commit.hash === '*' ? '*' : commit.hash.slice(0, 7),
    parents: commit.parents,
    author: commit.author,
    date: commit.date,
    subject: commit.message,
    refs: {
      heads: commit.heads || [],
      tags: (commit.tags || []).map((tag) => tag.name),
      remotes: (commit.remotes || []).map((remote) => remote.name),
      stash: commit.stash ? commit.stash.selector : null
    }
  }));
}

function applyToolContextToWorkspace(ctx) {
  if (!ctx || typeof ctx !== 'object') return;
  const sessionId = typeof ctx.session_id === 'string' ? ctx.session_id : '';
  const workdir = typeof ctx.workdir === 'string' ? ctx.workdir.trim() : '';
  const matchesActive = !activeSessionId || !sessionId || activeSessionId === sessionId;
  if (ctx.workdir_is_local === true && workdir) {
    if (matchesActive) {
      applyActiveWorkspace(sessionId || activeSessionId, workdir);
    } else if (setSessionWorkspaceState(sessionId, { workdir })) {
      notifyWorkspaceChanged(sessionId);
    }
  } else if (ctx.workdir_is_local === false && workdir) {
    if (matchesActive) {
      applyWorkspaceError('REMOTE_WORKSPACE', sessionId || activeSessionId);
    } else if (setSessionWorkspaceState(sessionId, { error: 'REMOTE_WORKSPACE' })) {
      notifyWorkspaceChanged(sessionId);
    }
  }
}

async function handleOverviewTool(msg) {
  const args = msg.args && typeof msg.args === 'object' ? msg.args : {};
  const ctx = args.session_context && typeof args.session_context === 'object' ? args.session_context : null;
  if (ctx) applyToolContextToWorkspace(ctx);
  let repoPath = typeof args.repoPath === 'string' && args.repoPath.trim() ? args.repoPath.trim() : '';
  if (!repoPath && ctx) {
    const ctxWorkdir = typeof ctx.workdir === 'string' ? ctx.workdir.trim() : '';
    if (ctx.workdir_is_local === true && ctxWorkdir) {
      repoPath = ctxWorkdir;
    } else if (ctx.workdir_is_local === false && ctxWorkdir) {
      throw new PluginError('REMOTE_WORKSPACE', runtime.remoteWorkspace);
    }
  }
  if (!repoPath) {
    const workspace = await detectActiveWorkspace();
    if (!workspace.ok) {
      const message = workspace.code === 'NO_WORKSPACE' ? runtime.noWorkspaceTool : workspace.message;
      throw new PluginError(workspace.code, message);
    }
    repoPath = workspace.workdir;
  }
  const repo = await resolveRepoPath(repoPath);
  const maxCommits = clampInt(args.maxCommits, 1, MAX_TOOL_COMMITS, DEFAULT_TOOL_COMMITS);
  const branch = typeof args.branch === 'string' && args.branch.trim() ? args.branch.trim() : undefined;
  const state = await nodeRequest('gitlane/state', { repo, maxCommits, branch });
  return {
    repo: state.repo,
    branch: state.branch,
    head: state.head,
    detached: state.detached,
    uncommitted: state.uncommitted,
    branches: state.branches,
    remotes: state.remotes,
    moreCommitsAvailable: state.moreCommitsAvailable,
    commits: summarizeCommits(state.commits || [])
  };
}

async function handleOpenTool(msg) {
  const args = msg.args && typeof msg.args === 'object' ? msg.args : {};
  const ui = args.cindy_ui && typeof args.cindy_ui === 'object' ? args.cindy_ui : {};
  const sessionId = typeof ui.sessionId === 'string' && ui.sessionId
    ? ui.sessionId
    : typeof args.sessionId === 'string' && args.sessionId
      ? args.sessionId
      : '';
  if (typeof cindy.taskView !== 'function') {
    throw new PluginError('UNSUPPORTED', runtime.openUnsupported);
  }
  const opened = await cindy.taskView(sessionId ? { sessionId } : {});
  if (!opened || opened.ok !== true) {
    const code = opened && opened.errorCode ? opened.errorCode : 'OPEN_FAILED';
    throw new PluginError(code, (opened && opened.message) || runtime.openFailed);
  }
  return {
    opened: true,
    sessionId: typeof opened.sessionId === 'string' && opened.sessionId
      ? opened.sessionId
      : sessionId || activeSessionId
  };
}

function sendToolResult(callId, ok, payload) {
  if (ok) {
    cindy.send({ type: 'tool-result', callId, ok: true, result: payload });
  } else {
    cindy.send({
      type: 'tool-result',
      callId,
      ok: false,
      errorCode: payload && payload.code ? payload.code : 'GITLANE_FAILED',
      message: payload && payload.message ? payload.message : runtime.gitFailed
    });
  }
}

cindy.onHostMessage(async function (msg) {
  if (!msg || typeof msg !== 'object') return;
  if (msg.type === 'tool-call' && msg.tool === 'gitlane_open') {
    try {
      const result = await handleOpenTool(msg);
      sendToolResult(msg.callId, true, result);
    } catch (error) {
      sendToolResult(msg.callId, false, {
        code: error && error.code ? error.code : 'OPEN_FAILED',
        message: error && error.message ? error.message : runtime.openFailed
      });
    }
    return;
  }
  if (msg.type === 'tool-call' && msg.tool === 'gitlane_overview') {
    try {
      const result = await handleOverviewTool(msg);
      sendToolResult(msg.callId, true, result);
    } catch (error) {
      sendToolResult(msg.callId, false, {
        code: error && error.code ? error.code : 'GITLANE_FAILED',
        message: error && error.message ? error.message : runtime.gitFailed
      });
    }
    return;
  }
  if (msg.type === 'event' && msg.name === 'did-session-switched') {
    const data = msg.data && typeof msg.data === 'object' ? msg.data : {};
    applyActiveWorkspace(data.sessionId, data.workdir);
    return;
  }
  if (msg.type === 'event' && msg.name === 'did-session-archived') {
    const data = msg.data && typeof msg.data === 'object' ? msg.data : {};
    if (typeof data.sessionId === 'string' && data.sessionId) clearActiveWorkspace(data.sessionId);
    return;
  }
  if (msg.type === 'host-context-changed') {
    applyHostContext(msg.context);
    const context = msg.context && typeof msg.context === 'object' ? msg.context : {};
    try {
      channel.postMessage({
        type: 'host-context-changed',
        context: { locale: context.locale, uiLocale: context.uiLocale }
      });
    } catch { /* panel closed */ }
  }
});

loadRuntimeLocale();
