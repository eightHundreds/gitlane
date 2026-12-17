'use strict';

const { execFile } = require('node:child_process');
const fs = require('node:fs/promises');
const path = require('node:path');
const { promisify } = require('node:util');
const {
  UNCOMMITTED,
  DEFAULT_MAX_COMMITS,
  MAX_COMMITS,
  assembleCommitGraph,
  uncommittedCommit
} = require('./graph.cjs');

const execFileAsync = promisify(execFile);
const LOG_SEP = 'XX7Nal-YARtTpjCikii9nJxER19D6diSyk-AWkPb';
const LOG_FORMAT = ['%H', '%P', '%an', '%ae', '%at', '%s'].join(LOG_SEP);
const DETAILS_FORMAT = ['%H', '%P', '%an', '%ae', '%at', '%cn', '%ce', '%ct', '%B'].join(LOG_SEP);
const MAX_BUFFER = 32 * 1024 * 1024;
const MAX_PATCH_CHARS = 200000;
const GIT_TIMEOUT_MS = 20000;
const MISSING_FILE_RE = /does not exist in|exists on disk, but not in|is in the index, but not at|did not match any files/i;

class GitError extends Error {
  constructor(code, message) {
    super(message || code);
    this.name = 'GitError';
    this.code = code || 'GIT_FAILED';
  }
}

function gitEnv(extra) {
  return {
    ...process.env,
    GIT_TERMINAL_PROMPT: '0',
    GIT_OPTIONAL_LOCKS: '0',
    GCM_INTERACTIVE: 'never',
    GIT_PAGER: 'cat',
    ...(extra || {})
  };
}

async function runGit(repo, args, options = {}) {
  try {
    const { stdout } = await execFileAsync('git', args, {
      cwd: repo,
      env: gitEnv(options.env),
      encoding: 'utf8',
      maxBuffer: MAX_BUFFER,
      timeout: options.timeout || GIT_TIMEOUT_MS,
      windowsHide: true
    });
    return stdout;
  } catch (error) {
    const stderr = String(error && error.stderr ? error.stderr : '').trim();
    const stdout = String(error && error.stdout ? error.stdout : '').trim();
    const detail = [stderr, stdout, error && error.message ? error.message : String(error)]
      .filter(Boolean)
      .join('\n')
      .trim();
    throw new GitError(options.errorCode || 'GIT_FAILED', detail || 'git command failed');
  }
}

function splitLines(text) {
  if (!text) return [];
  return String(text).replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
}

function isSafeRev(value) {
  return typeof value === 'string' && value.length > 0 && value.length <= 256
    && !value.startsWith('-') && !/[\0\r\n]/.test(value);
}

function assertSafeText(value, label) {
  if (typeof value !== 'string' || !value) {
    throw new GitError('INVALID_ARGS', (label || 'value') + ' is required');
  }
  if (/[\0\r\n]/.test(value)) {
    throw new GitError('INVALID_ARGS', 'invalid ' + (label || 'value'));
  }
}

function assertSafeRef(value, label) {
  assertSafeText(value, label);
  if (value.startsWith('-')) {
    throw new GitError('INVALID_ARGS', 'invalid ' + (label || 'value'));
  }
}

async function resolveRepo(inputPath) {
  if (typeof inputPath !== 'string' || inputPath.trim() === '') {
    throw new GitError('INVALID_ARGS', 'repository path is required');
  }
  const abs = path.resolve(inputPath.trim());
  let stdout;
  try {
    stdout = await runGit(abs, ['rev-parse', '--show-toplevel']);
  } catch (error) {
    throw new GitError('NOT_A_REPO', error instanceof Error ? error.message : 'not a git repository');
  }
  const toplevel = stdout.trim();
  if (!toplevel) throw new GitError('NOT_A_REPO', 'not a git repository');
  return path.resolve(toplevel);
}

async function getRefs(repo) {
  const refs = { head: null, heads: [], tags: [], remotes: [] };
  let stdout;
  try {
    stdout = await runGit(repo, ['show-ref', '-d', '--head']);
  } catch {
    return refs;
  }
  const tagIndex = new Map();
  const tags = [];
  for (const line of splitLines(stdout)) {
    if (!line) continue;
    const space = line.indexOf(' ');
    if (space < 0) continue;
    const hash = line.slice(0, space);
    const ref = line.slice(space + 1);
    if (ref.startsWith('refs/heads/')) {
      refs.heads.push({ hash, name: ref.slice('refs/heads/'.length) });
    } else if (ref.startsWith('refs/tags/')) {
      const annotated = ref.endsWith('^{}');
      let name = ref.slice('refs/tags/'.length);
      if (annotated) name = name.slice(0, -3);
      if (tagIndex.has(name)) {
        if (annotated) tags[tagIndex.get(name)] = { hash, name, annotated: true };
      } else {
        tagIndex.set(name, tags.length);
        tags.push({ hash, name, annotated });
      }
    } else if (ref.startsWith('refs/remotes/')) {
      if (!ref.endsWith('/HEAD')) {
        refs.remotes.push({ hash, name: ref.slice('refs/remotes/'.length) });
      }
    } else if (ref === 'HEAD') {
      refs.head = hash;
    }
  }
  refs.tags = tags;
  return refs;
}

async function branchFromSymbolicRef(repo) {
  try {
    const stdout = await runGit(repo, ['symbolic-ref', '--quiet', 'HEAD']);
    const ref = stdout.trim();
    if (ref.startsWith('refs/heads/')) return ref.slice('refs/heads/'.length);
    return ref || null;
  } catch {
    return null;
  }
}

async function getHeadBranch(repo) {
  try {
    const stdout = await runGit(repo, ['rev-parse', '--abbrev-ref', 'HEAD']);
    const name = stdout.trim();
    if (!name || name === 'HEAD') return branchFromSymbolicRef(repo);
    return name;
  } catch {
    return branchFromSymbolicRef(repo);
  }
}

async function listRemotes(repo) {
  try {
    const stdout = await runGit(repo, ['remote']);
    return splitLines(stdout).map((line) => line.trim()).filter(Boolean);
  } catch {
    return [];
  }
}

async function listStashes(repo) {
  let stdout;
  try {
    stdout = await runGit(repo, [
      'stash', 'list', '--format=%H%x1f%gd%x1f%P%x1f%at%x1f%an%x1f%ae%x1f%s'
    ]);
  } catch {
    return [];
  }
  const stashes = [];
  for (const line of splitLines(stdout)) {
    if (!line) continue;
    const fields = line.split('\x1f');
    while (fields.length < 7) fields.push('');
    const hash = fields[0];
    const selector = fields[1];
    if (!hash || !selector) continue;
    const parentHashes = fields[2] ? fields[2].trim().split(/\s+/).filter(Boolean) : [];
    const date = Number.parseInt(fields[3], 10);
    stashes.push({
      hash,
      selector,
      baseHash: parentHashes.length ? parentHashes[0] : null,
      date: Number.isFinite(date) ? date : 0,
      author: fields[4],
      email: fields[5],
      message: fields[6] || selector
    });
  }
  return stashes;
}

async function countUncommitted(repo) {
  const stdout = await runGit(repo, ['status', '--untracked-files=all', '--porcelain']);
  let count = 0;
  for (const line of splitLines(stdout)) if (line) count += 1;
  return count;
}

async function headExists(repo) {
  try {
    await runGit(repo, ['rev-parse', '--verify', 'HEAD']);
    return true;
  } catch {
    return false;
  }
}

async function repoHasCommits(repo) {
  try {
    const stdout = await runGit(repo, ['rev-list', '-n', '1', '--all']);
    return stdout.trim() !== '';
  } catch {
    return false;
  }
}

async function readCommitLog(repo, options) {
  const args = [
    '-c', 'log.showSignature=false',
    'log',
    '--max-count=' + options.maxCommits,
    '--format=' + LOG_FORMAT,
    '--date-order'
  ];
  if (options.branchFilter && options.branchFilter.length > 0) {
    for (const branch of options.branchFilter) {
      if (isSafeRev(branch)) args.push(branch);
    }
  } else {
    args.push('--branches');
    if (options.showTags) args.push('--tags');
    if (options.showRemoteBranches) args.push('--remotes');
    if (options.hasHead) args.push('HEAD');
    for (const tip of options.extraTips || []) {
      if (isSafeRev(tip)) args.push(tip);
    }
  }
  args.push('--');
  let stdout;
  try {
    stdout = await runGit(repo, args);
  } catch (error) {
    if (options.branchFilter && options.branchFilter.length > 0) {
      throw new GitError('BRANCH_NOT_FOUND', error instanceof Error ? error.message : 'branch not found');
    }
    throw error;
  }
  const commits = [];
  for (const line of splitLines(stdout)) {
    if (!line) continue;
    const parts = line.split(LOG_SEP);
    if (parts.length < 6) continue;
    const date = Number.parseInt(parts[4], 10);
    commits.push({
      hash: parts[0],
      parents: parts[1] ? parts[1].split(' ').filter(Boolean) : [],
      author: parts[2],
      email: parts[3],
      date: Number.isFinite(date) ? date : 0,
      message: parts[5]
    });
  }
  return commits;
}

function clampMaxCommits(value) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) return DEFAULT_MAX_COMMITS;
  return Math.max(1, Math.min(MAX_COMMITS, Math.trunc(parsed)));
}

async function getCommits(repo, options = {}) {
  const maxCommits = clampMaxCommits(options.maxCommits);
  let branchFilter = null;
  if (Array.isArray(options.branches) && options.branches.length > 0) {
    const branches = options.branches
      .map((branch) => (typeof branch === 'string' ? branch.trim() : ''))
      .filter(Boolean);
    for (const branch of branches) {
      if (!isSafeRev(branch)) throw new GitError('INVALID_REV', 'invalid branch');
    }
    if (branches.length > 0) branchFilter = branches;
  } else {
    const branch = typeof options.branch === 'string' && options.branch.trim() ? options.branch.trim() : null;
    if (branch && !isSafeRev(branch)) throw new GitError('INVALID_REV', 'invalid branch');
    if (branch) branchFilter = [branch];
  }
  const showTags = options.showTags !== false;
  const showRemoteBranches = options.showRemotes !== false;
  const showStashes = options.showStashes !== false;

  const [hasHead, hasCommits, refs, stashList, uncommittedCount, currentBranch, remotes] = await Promise.all([
    headExists(repo),
    repoHasCommits(repo),
    getRefs(repo),
    showStashes ? listStashes(repo) : Promise.resolve([]),
    countUncommitted(repo),
    getHeadBranch(repo),
    listRemotes(repo)
  ]);

  const stashBaseHashes = [];
  const seenBases = new Set();
  for (const stash of stashList) {
    if (stash.baseHash && !seenBases.has(stash.baseHash)) {
      seenBases.add(stash.baseHash);
      stashBaseHashes.push(stash.baseHash);
    }
  }

  let logCommits = [];
  if (hasCommits) {
    logCommits = await readCommitLog(repo, {
      maxCommits,
      branchFilter,
      showRemoteBranches,
      showTags,
      hasHead,
      extraTips: stashBaseHashes
    });
  }
  const moreCommitsAvailable = logCommits.length >= maxCommits;
  const uncommittedRow = uncommittedCount > 0
    ? uncommittedCommit(refs.head, uncommittedCount, Math.floor(Date.now() / 1000))
    : null;
  const { commits, layout } = assembleCommitGraph(
    logCommits,
    stashList,
    uncommittedRow,
    refs,
    showTags,
    showRemoteBranches
  );
  return {
    repo,
    head: refs.head,
    moreCommitsAvailable,
    maxCommits,
    branches: refs.heads.map((head) => head.name),
    remotes,
    branch: currentBranch,
    detached: currentBranch === null && refs.head !== null,
    commits,
    layout
  };
}

async function getRepoInfo(repo) {
  const [refs, branch, uncommitted] = await Promise.all([
    getRefs(repo),
    getHeadBranch(repo),
    countUncommitted(repo)
  ]);
  return {
    repo,
    head: refs.head,
    branch,
    detached: branch === null && refs.head !== null,
    uncommitted
  };
}

async function getTagDetails(repo, name) {
  if (typeof name !== 'string' || !name || name.startsWith('-') || /[\0\r\n]/.test(name)) {
    throw new GitError('INVALID_ARGS', 'invalid tag name');
  }
  let objectType;
  try {
    objectType = (await runGit(repo, ['cat-file', '-t', 'refs/tags/' + name])).trim();
  } catch {
    throw new GitError('NOT_FOUND', 'tag not found: ' + name);
  }
  const commitHash = (await runGit(repo, ['rev-parse', 'refs/tags/' + name + '^{}'])).trim();
  if (objectType !== 'tag') {
    return { name, annotated: false, tagHash: commitHash, commitHash };
  }
  const tagHash = (await runGit(repo, ['rev-parse', 'refs/tags/' + name])).trim();
  const payload = await runGit(repo, ['cat-file', '-p', 'refs/tags/' + name]);
  const taggerLine = splitLines(payload).find((line) => line.startsWith('tagger ')) || '';
  const blank = payload.indexOf('\n\n');
  const message = blank >= 0 ? payload.slice(blank + 2).replace(/\n+$/, '') : '';
  const details = {
    name,
    annotated: true,
    tagHash,
    commitHash,
    tagger: '',
    email: '',
    date: 0,
    message
  };
  const match = /^tagger (.+) <([^>]+)> (\d+)/.exec(taggerLine);
  if (match) {
    details.tagger = match[1];
    details.email = match[2];
    details.date = Number.parseInt(match[3], 10) || 0;
  }
  return details;
}

async function getCommitComparison(repo, fromHash, toHash) {
  const from = typeof fromHash === 'string' ? fromHash : '';
  const to = typeof toHash === 'string' ? toHash : '';
  if ((from && !isSafeRev(from)) || (to && !isSafeRev(to))) {
    throw new GitError('INVALID_REV', 'invalid revision');
  }
  const toUncommitted = to === UNCOMMITTED;
  const [nameStatuses, numStats, status] = await Promise.all([
    getDiffNameStatus(repo, from, to),
    getDiffNumStat(repo, from, to),
    toUncommitted ? getStatusFiles(repo) : Promise.resolve(null)
  ]);
  return {
    fromHash: from,
    toHash: to,
    fileChanges: mergeFileChanges(nameStatuses, numStats, status)
  };
}

async function getFileDiffSides(repo, status, fromHash, toHash, oldFilePath, newFilePath, filePath) {
  const kind = typeof status === 'string' && status ? status : 'M';
  const from = typeof fromHash === 'string' ? fromHash : '';
  const to = typeof toHash === 'string' ? toHash : '';
  const oldPath = typeof oldFilePath === 'string' ? oldFilePath : '';
  const newPath = typeof newFilePath === 'string' ? newFilePath : '';
  const pathValue = typeof filePath === 'string' ? filePath : '';
  const leftPath = oldPath || pathValue;
  const rightPath = newPath || pathValue;
  let left = '';
  let right = '';
  if (kind !== 'A' && kind !== 'U') {
    left = await getFileAtRevision(repo, from, leftPath);
  }
  if (kind !== 'D') {
    right = await getFileAtRevision(repo, to, rightPath);
  }
  const rightRev = to === UNCOMMITTED ? 'Working Tree' : to;
  return {
    left: { rev: from, path: leftPath, content: left },
    right: { rev: rightRev, path: rightPath, content: right },
    status: kind
  };
}

function parseNameStatusZ(stdout, dropFirst) {
  let parts = String(stdout || '').split('\0');
  if (dropFirst && parts.length > 0) parts = parts.slice(1);
  const records = [];
  let i = 0;
  while (i < parts.length) {
    const spec = parts[i];
    if (!spec) {
      i += 1;
      continue;
    }
    const kind = spec[0];
    if (kind === 'R' || kind === 'C') {
      if (i + 2 >= parts.length || !parts[i + 1] || !parts[i + 2]) break;
      records.push({ type: 'R', oldFilePath: parts[i + 1], newFilePath: parts[i + 2] });
      i += 3;
    } else if (kind === 'A' || kind === 'M' || kind === 'D' || kind === 'T') {
      if (i + 1 >= parts.length || !parts[i + 1]) break;
      records.push({
        type: kind === 'T' ? 'M' : kind,
        oldFilePath: parts[i + 1],
        newFilePath: parts[i + 1]
      });
      i += 2;
    } else {
      i += 1;
    }
  }
  return records;
}

function parseNumStatZ(stdout, dropFirst) {
  let parts = String(stdout || '').split('\0');
  if (dropFirst && parts.length > 0) parts = parts.slice(1);
  const records = [];
  let i = 0;
  while (i < parts.length && parts[i]) {
    const fields = parts[i].split('\t');
    if (fields.length !== 3) break;
    const additions = fields[0] === '-' ? null : Number.parseInt(fields[0], 10);
    const deletions = fields[1] === '-' ? null : Number.parseInt(fields[1], 10);
    const record = {
      filePath: '',
      additions: Number.isFinite(additions) ? additions : null,
      deletions: Number.isFinite(deletions) ? deletions : null
    };
    if (fields[2]) {
      record.filePath = fields[2];
      records.push(record);
      i += 1;
    } else {
      if (i + 2 >= parts.length) break;
      record.filePath = parts[i + 2];
      records.push(record);
      i += 3;
    }
  }
  return records;
}

async function execDiff(repo, fromHash, toHash, flag) {
  const filter = 'AMDR';
  const same = Boolean(fromHash && toHash && fromHash === toHash);
  let args;
  let dropFirst = false;
  if (same || !fromHash) {
    args = ['diff-tree', flag, '-r', '--root', '--find-renames', '--diff-filter=' + filter, '-z', toHash];
    dropFirst = true;
  } else {
    args = ['diff', flag, '--find-renames', '--diff-filter=' + filter, '-z', fromHash];
    if (toHash && toHash !== UNCOMMITTED) args.push(toHash);
  }
  const stdout = await runGit(repo, args);
  return { stdout, dropFirst };
}

async function getDiffNameStatus(repo, fromHash, toHash) {
  const { stdout, dropFirst } = await execDiff(repo, fromHash, toHash, '--name-status');
  return parseNameStatusZ(stdout, dropFirst);
}

async function getDiffNumStat(repo, fromHash, toHash) {
  const { stdout, dropFirst } = await execDiff(repo, fromHash, toHash, '--numstat');
  return parseNumStatZ(stdout, dropFirst);
}

function parsePorcelainZ(stdout) {
  const output = String(stdout || '').split('\0');
  const entries = [];
  let i = 0;
  while (i < output.length && output[i]) {
    if (output[i].length < 4) break;
    const entry = {
      c1: output[i][0],
      c2: output[i][1],
      filePath: output[i].slice(3)
    };
    entries.push(entry);
    if (entry.c1 === 'R' || entry.c2 === 'R' || entry.c1 === 'C' || entry.c2 === 'C') i += 2;
    else i += 1;
  }
  return entries;
}

async function readPorcelainStatus(repo) {
  const stdout = await runGit(repo, ['status', '-s', '--untracked-files=all', '--porcelain', '-z']);
  return parsePorcelainZ(stdout);
}

async function getStatusFiles(repo) {
  const status = { deleted: [], untracked: [] };
  const entries = await readPorcelainStatus(repo);
  for (const entry of entries) {
    if (entry.c1 === 'D' || entry.c2 === 'D') status.deleted.push(entry.filePath);
    else if (entry.c1 === '?' || entry.c2 === '?') status.untracked.push(entry.filePath);
  }
  return status;
}

function mergeFileChanges(nameStatuses, numStats, status) {
  const fileChanges = [];
  const lookup = new Map();
  for (const record of nameStatuses) {
    lookup.set(record.newFilePath, fileChanges.length);
    fileChanges.push({
      oldFilePath: record.oldFilePath,
      newFilePath: record.newFilePath,
      type: record.type,
      additions: null,
      deletions: null
    });
  }
  if (status) {
    for (const filePath of status.deleted) {
      if (lookup.has(filePath)) {
        fileChanges[lookup.get(filePath)].type = 'D';
      } else {
        lookup.set(filePath, fileChanges.length);
        fileChanges.push({ oldFilePath: filePath, newFilePath: filePath, type: 'D', additions: null, deletions: null });
      }
    }
    for (const filePath of status.untracked) {
      if (lookup.has(filePath)) {
        const change = fileChanges[lookup.get(filePath)];
        if (change.type === 'D') change.type = 'M';
        continue;
      }
      lookup.set(filePath, fileChanges.length);
      fileChanges.push({ oldFilePath: filePath, newFilePath: filePath, type: 'U', additions: null, deletions: null });
    }
  }
  for (const record of numStats) {
    if (lookup.has(record.filePath)) {
      const change = fileChanges[lookup.get(record.filePath)];
      change.additions = record.additions;
      change.deletions = record.deletions;
    }
  }
  return fileChanges;
}

function assertInsideRepo(repo, filePath) {
  const root = path.resolve(repo);
  const resolved = path.resolve(repo, filePath);
  if (resolved !== root && !resolved.startsWith(root + path.sep)) {
    throw new GitError('INVALID_ARGS', 'Path is outside the repository');
  }
  return resolved;
}

async function readWorkingTreeFile(repo, filePath) {
  const abs = assertInsideRepo(repo, filePath);
  let info;
  try {
    info = await fs.lstat(abs);
  } catch (error) {
    if (error && error.code === 'ENOENT') return '';
    throw error;
  }
  if (info.isSymbolicLink()) return fs.readlink(abs);
  if (!info.isFile()) return '';
  const realFile = await fs.realpath(abs);
  const realRoot = await fs.realpath(repo);
  if (realFile !== realRoot && !realFile.startsWith(realRoot + path.sep)) {
    throw new GitError('INVALID_ARGS', 'Path is outside the repository');
  }
  return fs.readFile(realFile, 'utf8');
}

async function getFileAtRevision(repo, rev, filePath) {
  if (!filePath) throw new GitError('INVALID_ARGS', 'file path is required');
  assertInsideRepo(repo, filePath);
  if (!rev || rev === UNCOMMITTED) return readWorkingTreeFile(repo, filePath);
  if (!isSafeRev(rev)) throw new GitError('INVALID_REV', 'invalid revision');
  try {
    return await runGit(repo, ['show', rev + ':' + filePath]);
  } catch (error) {
    if (error instanceof Error && MISSING_FILE_RE.test(error.message)) return '';
    throw error;
  }
}

async function getUnbornFileChanges(repo) {
  const entries = await readPorcelainStatus(repo);
  return entries.map((entry) => {
    let kind = 'M';
    if (entry.c1 === '?' || entry.c2 === '?') kind = 'U';
    else if (entry.c1 === 'A' || entry.c2 === 'A') kind = 'A';
    else if (entry.c1 === 'D' || entry.c2 === 'D') kind = 'D';
    return { oldFilePath: entry.filePath, newFilePath: entry.filePath, type: kind, additions: null, deletions: null };
  });
}

async function getCommitDetails(repo, hash) {
  if (hash !== UNCOMMITTED && !isSafeRev(hash)) {
    throw new GitError('INVALID_REV', 'invalid commit hash');
  }
  if (hash === UNCOMMITTED) {
    const refs = await getRefs(repo);
    if (!refs.head) {
      const changes = await getUnbornFileChanges(repo);
      const now = Math.floor(Date.now() / 1000);
      return {
        hash: UNCOMMITTED,
        parents: [],
        author: '',
        email: '',
        date: now,
        committer: '',
        committerEmail: '',
        committerDate: now,
        body: 'Working tree (no commits yet)',
        fileChanges: changes,
        fromHash: null,
        toHash: UNCOMMITTED
      };
    }
    const [nameStatuses, numStats, status] = await Promise.all([
      getDiffNameStatus(repo, refs.head, UNCOMMITTED),
      getDiffNumStat(repo, refs.head, UNCOMMITTED),
      getStatusFiles(repo)
    ]);
    const now = Math.floor(Date.now() / 1000);
    return {
      hash: UNCOMMITTED,
      parents: [refs.head],
      author: '',
      email: '',
      date: now,
      committer: '',
      committerEmail: '',
      committerDate: now,
      body: '',
      fileChanges: mergeFileChanges(nameStatuses, numStats, status),
      fromHash: refs.head,
      toHash: UNCOMMITTED
    };
  }

  const stdout = await runGit(repo, [
    '-c', 'log.showSignature=false',
    'show', '--quiet', hash, '--format=' + DETAILS_FORMAT
  ]);
  const parts = stdout.split(LOG_SEP);
  if (parts.length < 9) throw new GitError('GIT_FAILED', 'could not parse commit details');
  const parents = parts[1] ? parts[1].trim().split(/\s+/).filter(Boolean) : [];
  const fromHash = parents.length > 0 ? hash + '^' : hash;
  const [nameStatuses, numStats] = await Promise.all([
    getDiffNameStatus(repo, fromHash, hash),
    getDiffNumStat(repo, fromHash, hash)
  ]);
  const date = Number.parseInt(parts[4], 10);
  const committerDate = Number.parseInt(parts[7], 10);
  const body = parts.slice(8).join(LOG_SEP).replace(/\n+$/, '');
  return {
    hash: parts[0],
    parents,
    author: parts[2],
    email: parts[3],
    date: Number.isFinite(date) ? date : 0,
    committer: parts[5],
    committerEmail: parts[6],
    committerDate: Number.isFinite(committerDate) ? committerDate : 0,
    body,
    fileChanges: mergeFileChanges(nameStatuses, numStats, null),
    fromHash: parents.length > 0 ? parents[0] : hash,
    toHash: hash
  };
}

function synthesizeUntrackedPatch(filePath, content) {
  const lines = String(content || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
  if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
  const body = lines.map((line) => '+' + line).join('\n');
  return [
    `diff --git a/${filePath} b/${filePath}`,
    'new file mode 100644',
    '--- /dev/null',
    `+++ b/${filePath}`,
    `@@ -0,0 +1,${lines.length} @@`,
    body
  ].join('\n') + '\n';
}

function truncatePatch(patch) {
  if (patch.length <= MAX_PATCH_CHARS) return { patch, truncated: false };
  let cut = patch.slice(0, MAX_PATCH_CHARS);
  const newline = cut.lastIndexOf('\n');
  if (newline > MAX_PATCH_CHARS * 0.7) cut = cut.slice(0, newline + 1);
  return { patch: cut, truncated: true };
}

async function getFileDiff(repo, params = {}) {
  const status = typeof params.status === 'string' && params.status ? params.status : 'M';
  const oldPath = typeof params.oldPath === 'string' ? params.oldPath : (params.path || '');
  const newPath = typeof params.newPath === 'string' ? params.newPath : oldPath;
  const fromHash = typeof params.fromHash === 'string' ? params.fromHash : '';
  const toHash = typeof params.toHash === 'string' ? params.toHash : '';
  if (!newPath && !oldPath) throw new GitError('INVALID_ARGS', 'file path is required');
  if (/[\0\r\n]/.test(oldPath) || /[\0\r\n]/.test(newPath)) {
    throw new GitError('INVALID_ARGS', 'invalid file path');
  }

  let patch = '';
  if (status === 'U') {
    const content = await readWorkingTreeFile(repo, newPath || oldPath);
    patch = synthesizeUntrackedPatch(newPath || oldPath, content);
  } else if (toHash === UNCOMMITTED) {
    const args = ['diff', '--no-color', '--no-ext-diff', '--find-renames'];
    if (fromHash && isSafeRev(fromHash)) args.push(fromHash);
    args.push('--', oldPath || newPath, newPath || oldPath);
    patch = await runGit(repo, args);
    if (!patch && !fromHash) {
      patch = await runGit(repo, ['diff', '--cached', '--no-color', '--no-ext-diff', '--find-renames', '--', oldPath || newPath, newPath || oldPath]);
    }
  } else if (!fromHash || fromHash === toHash) {
    if (!isSafeRev(toHash)) throw new GitError('INVALID_REV', 'invalid revision');
    patch = await runGit(repo, [
      'show', '--format=', '--patch', '--no-color', '--no-ext-diff', '--find-renames',
      toHash, '--', oldPath || newPath, newPath || oldPath
    ]);
  } else {
    if (!isSafeRev(fromHash) || !isSafeRev(toHash)) throw new GitError('INVALID_REV', 'invalid revision');
    patch = await runGit(repo, [
      'diff', '--no-color', '--no-ext-diff', '--find-renames',
      fromHash, toHash, '--', oldPath || newPath, newPath || oldPath
    ]);
  }
  const result = truncatePatch(patch);
  return { patch: result.patch, truncated: result.truncated, status };
}

async function getState(inputRepo, options = {}) {
  const repo = await resolveRepo(inputRepo);
  const state = await getCommits(repo, options);
  const uncommittedRow = state.commits.find((commit) => commit.hash === UNCOMMITTED);
  return { ...state, repo, uncommitted: uncommittedRow && uncommittedRow.uncommittedCount ? uncommittedRow.uncommittedCount : 0 };
}

module.exports = {
  UNCOMMITTED,
  GitError,
  runGit,
  resolveRepo,
  getRefs,
  getHeadBranch,
  listRemotes,
  listStashes,
  countUncommitted,
  getCommits,
  getRepoInfo,
  getTagDetails,
  getCommitComparison,
  getFileDiffSides,
  getCommitDetails,
  getFileAtRevision,
  getFileDiff,
  getState,
  parseNameStatusZ,
  parseNumStatZ,
  parsePorcelainZ,
  mergeFileChanges,
  isSafeRev,
  assertSafeText,
  assertSafeRef,
  clampMaxCommits
};
