'use strict';

const {
  GitError,
  runGit,
  getRepoInfo,
  assertSafeRef,
  assertSafeText
} = require('./git.cjs');

const NETWORK_TIMEOUT_MS = 120000;

function strParam(params, ...keys) {
  for (const key of keys) {
    if (typeof params[key] === 'string') return params[key];
  }
  return '';
}

function boolParam(params, key) {
  return params[key] === true;
}

function parentIndex(params) {
  const value = params.parentIndex;
  if (value === undefined || value === null || value === '' || value === false || value === 0) return '';
  if (typeof value === 'number') return Number.isFinite(value) ? String(Math.trunc(value)) : '';
  if (typeof value === 'string') return value;
  return String(value);
}

function runGitEdit(repo, args) {
  return runGit(repo, args, {
    env: { GIT_EDITOR: 'true', GIT_SEQUENCE_EDITOR: 'true' }
  });
}

function runNetworkGit(repo, args) {
  return runGit(repo, args, { timeout: NETWORK_TIMEOUT_MS });
}

function stashSelector(params) {
  const selector = strParam(params, 'selector');
  return selector || 'stash@{0}';
}

async function checkout(repo, params) {
  const target = strParam(params, 'target', 'hash', 'branch');
  assertSafeRef(target, 'checkout target');
  await runGit(repo, ['checkout', target]);
  return getRepoInfo(repo);
}

async function createBranch(repo, params) {
  const name = strParam(params, 'name');
  const commitHash = strParam(params, 'commitHash', 'hash');
  assertSafeRef(name, 'branch name');
  assertSafeRef(commitHash, 'commit hash');
  if (commitHash === '*') throw new GitError('INVALID_ARGS', 'commit hash is required');
  const checkoutAfter = boolParam(params, 'checkout');
  const force = boolParam(params, 'force');
  if (checkoutAfter && !force) {
    await runGit(repo, ['checkout', '-b', name, commitHash]);
  } else {
    const args = ['branch'];
    if (force) args.push('-f');
    args.push(name, commitHash);
    await runGit(repo, args);
    if (checkoutAfter) await runGit(repo, ['checkout', name]);
  }
  return getRepoInfo(repo);
}

async function deleteBranch(repo, params) {
  const name = strParam(params, 'name');
  assertSafeRef(name, 'branch name');
  await runGit(repo, ['branch', boolParam(params, 'force') ? '-D' : '-d', name]);
  return getRepoInfo(repo);
}

async function renameBranch(repo, params) {
  const oldName = strParam(params, 'oldName');
  const newName = strParam(params, 'newName');
  assertSafeRef(oldName, 'old branch name');
  assertSafeRef(newName, 'new branch name');
  await runGit(repo, ['branch', '-m', oldName, newName]);
  return getRepoInfo(repo);
}

async function mergeRef(repo, params) {
  const ref = strParam(params, 'ref', 'hash');
  assertSafeRef(ref, 'merge ref');
  const dirtyBefore = (await runGit(repo, ['status', '--untracked-files=all', '--porcelain'])).trim() !== '';
  const args = ['merge', '--no-edit'];
  if (boolParam(params, 'noFastForward')) args.push('--no-ff');
  const squash = boolParam(params, 'squash');
  if (squash) args.push('--squash');
  args.push(ref);
  await runGitEdit(repo, args);
  if (!squash) return getRepoInfo(repo);
  try {
    await runGitEdit(repo, ['commit', '--no-edit', '-m', 'Squash merge ' + ref]);
  } catch (error) {
    if (error instanceof Error && error.message.toLowerCase().includes('nothing to commit')) {
      return getRepoInfo(repo);
    }
    await runGit(repo, ['reset', dirtyBefore ? '--mixed' : '--hard', 'HEAD']).catch(() => {});
    throw error;
  }
  return getRepoInfo(repo);
}

async function rebaseOnto(repo, params) {
  const ref = strParam(params, 'ref', 'hash');
  assertSafeRef(ref, 'rebase ref');
  await runGitEdit(repo, ['rebase', ref]);
  return getRepoInfo(repo);
}

async function resetTo(repo, params) {
  const target = strParam(params, 'hash', 'commit') || 'HEAD';
  assertSafeRef(target, 'reset target');
  const mode = strParam(params, 'mode');
  const flag = mode === 'soft' ? '--soft' : mode === 'hard' ? '--hard' : '--mixed';
  await runGit(repo, ['reset', flag, target]);
  return getRepoInfo(repo);
}

async function cherryPick(repo, params) {
  const hash = strParam(params, 'hash');
  assertSafeRef(hash, 'commit hash');
  const args = ['cherry-pick'];
  if (boolParam(params, 'recordOrigin')) args.push('-x');
  if (boolParam(params, 'noCommit')) args.push('-n');
  const parent = parentIndex(params);
  if (parent) args.push('-m', parent);
  args.push(hash);
  await runGitEdit(repo, args);
  return getRepoInfo(repo);
}

async function revertCommit(repo, params) {
  const hash = strParam(params, 'hash');
  assertSafeRef(hash, 'commit hash');
  const args = ['revert', '--no-edit'];
  const parent = parentIndex(params);
  if (parent) args.push('-m', parent);
  args.push(hash);
  await runGitEdit(repo, args);
  return getRepoInfo(repo);
}

async function dropCommit(repo, params) {
  const hash = strParam(params, 'hash');
  assertSafeRef(hash, 'commit hash');
  const line = await runGit(repo, ['rev-list', '--parents', '-n', '1', hash]);
  const parts = line.trim().split(/\s+/).filter(Boolean);
  if (parts.length > 2) throw new GitError('INVALID_ARGS', 'cannot drop a merge commit');
  if (parts.length < 2) throw new GitError('INVALID_ARGS', 'cannot drop a root commit');
  await runGitEdit(repo, ['rebase', '--onto', hash + '^', hash]);
  return getRepoInfo(repo);
}

async function addTag(repo, params) {
  const name = strParam(params, 'name');
  const hash = strParam(params, 'hash');
  assertSafeRef(name, 'tag name');
  assertSafeRef(hash, 'commit hash');
  const annotated = params.annotated !== false;
  const args = ['tag'];
  if (annotated) {
    const message = strParam(params, 'message') || name;
    args.push('-a', '-m', message);
  }
  args.push(name, hash);
  await runGit(repo, args);
  return getRepoInfo(repo);
}

async function deleteTag(repo, params) {
  const name = strParam(params, 'name');
  assertSafeRef(name, 'tag name');
  await runGit(repo, ['tag', '-d', name]);
  const remote = strParam(params, 'remote');
  if (remote) {
    assertSafeRef(remote, 'remote');
    await runNetworkGit(repo, ['push', remote, ':refs/tags/' + name]);
  }
  return getRepoInfo(repo);
}

async function pushTag(repo, params) {
  const name = strParam(params, 'name');
  const remote = strParam(params, 'remote');
  assertSafeRef(name, 'tag name');
  assertSafeRef(remote, 'remote');
  await runNetworkGit(repo, ['push', remote, 'refs/tags/' + name]);
  return getRepoInfo(repo);
}

async function pushBranch(repo, params) {
  const name = strParam(params, 'name');
  const remote = strParam(params, 'remote');
  assertSafeRef(name, 'branch name');
  assertSafeRef(remote, 'remote');
  const args = ['push'];
  if (boolParam(params, 'setUpstream')) args.push('-u');
  if (boolParam(params, 'forceWithLease')) args.push('--force-with-lease');
  else if (boolParam(params, 'force')) args.push('--force');
  args.push(remote, name);
  await runNetworkGit(repo, args);
  return getRepoInfo(repo);
}

async function fetchRemotes(repo, params) {
  const args = ['fetch'];
  if (boolParam(params, 'prune')) args.push('--prune');
  const remote = strParam(params, 'remote');
  if (remote) {
    assertSafeRef(remote, 'remote');
    args.push(remote);
  } else {
    args.push('--all');
  }
  await runNetworkGit(repo, args);
  return getRepoInfo(repo);
}

async function pullBranch(repo, params) {
  const remote = strParam(params, 'remote');
  const branch = strParam(params, 'branch');
  assertSafeRef(remote, 'remote');
  assertSafeRef(branch, 'branch name');
  const args = ['pull', '--no-edit'];
  if (boolParam(params, 'noFastForward')) args.push('--no-ff');
  if (boolParam(params, 'squash')) args.push('--squash');
  args.push(remote, branch);
  await runGitEdit(repo, args);
  return getRepoInfo(repo);
}

async function deleteRemoteBranch(repo, params) {
  const remote = strParam(params, 'remote');
  const name = strParam(params, 'name');
  assertSafeRef(remote, 'remote');
  assertSafeRef(name, 'branch name');
  await runNetworkGit(repo, ['push', remote, '--delete', name]);
  return getRepoInfo(repo);
}

async function fetchIntoLocal(repo, params) {
  const remote = strParam(params, 'remote');
  const remoteBranch = strParam(params, 'remoteBranch');
  const localBranch = strParam(params, 'localBranch');
  assertSafeRef(remote, 'remote');
  assertSafeRef(remoteBranch, 'remote branch');
  assertSafeRef(localBranch, 'local branch');
  const spec = 'refs/heads/' + remoteBranch + ':refs/heads/' + localBranch;
  const args = ['fetch'];
  if (boolParam(params, 'force')) args.push('--force');
  args.push(remote, spec);
  await runNetworkGit(repo, args);
  return getRepoInfo(repo);
}

async function stashPush(repo, params) {
  const args = ['stash', 'push'];
  if (boolParam(params, 'includeUntracked')) args.push('-u');
  const message = strParam(params, 'message');
  if (message) {
    assertSafeText(message, 'stash message');
    args.push('-m', message);
  }
  await runGit(repo, args);
  return getRepoInfo(repo);
}

async function stashApply(repo, params) {
  const selector = stashSelector(params);
  assertSafeRef(selector, 'stash selector');
  const args = ['stash', 'apply'];
  if (boolParam(params, 'reinstateIndex')) args.push('--index');
  args.push(selector);
  await runGit(repo, args);
  return getRepoInfo(repo);
}

async function stashPop(repo, params) {
  const selector = stashSelector(params);
  assertSafeRef(selector, 'stash selector');
  const args = ['stash', 'pop'];
  if (boolParam(params, 'reinstateIndex')) args.push('--index');
  args.push(selector);
  await runGit(repo, args);
  return getRepoInfo(repo);
}

async function stashDrop(repo, params) {
  const selector = stashSelector(params);
  assertSafeRef(selector, 'stash selector');
  await runGit(repo, ['stash', 'drop', selector]);
  return getRepoInfo(repo);
}

async function stashBranch(repo, params) {
  const name = strParam(params, 'name');
  assertSafeRef(name, 'branch name');
  const selector = stashSelector(params);
  assertSafeRef(selector, 'stash selector');
  await runGit(repo, ['stash', 'branch', name, selector]);
  return getRepoInfo(repo);
}

async function cleanUntracked(repo, params) {
  const args = ['clean', '-f'];
  if (params.directories !== false) args.push('-d');
  await runGit(repo, args);
  return getRepoInfo(repo);
}

const actionMap = {
  checkout,
  createBranch,
  deleteBranch,
  renameBranch,
  merge: mergeRef,
  rebase: rebaseOnto,
  reset: resetTo,
  cherryPick,
  revert: revertCommit,
  dropCommit,
  addTag,
  deleteTag,
  pushTag,
  pushBranch,
  fetch: fetchRemotes,
  pull: pullBranch,
  deleteRemoteBranch,
  fetchIntoLocal,
  stash: stashPush,
  stashApply,
  stashPop,
  stashDrop,
  stashBranch,
  clean: cleanUntracked,
  resetUncommitted: (repo, params) => resetTo(repo, { hash: 'HEAD', mode: strParam(params, 'mode') || 'mixed' })
};

async function runAction(repo, action, params) {
  const fn = actionMap[action];
  if (!fn) throw new GitError('INVALID_ARGS', 'unknown action: ' + String(action));
  return fn(repo, params && typeof params === 'object' ? params : {});
}

module.exports = { runAction };
