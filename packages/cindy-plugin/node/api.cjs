'use strict';

const {
  GitError,
  UNCOMMITTED,
  getCommits,
  getRepoInfo,
  getCommitDetails,
  getCommitComparison,
  getTagDetails,
  getFileAtRevision,
  getFileDiffSides
} = require('./git.cjs');
const { runAction } = require('./actions.cjs');

function parseMax(value) {
  const parsed = Number.parseInt(value || '', 10);
  return Number.isFinite(parsed) ? parsed : 0;
}

function splitBranches(value) {
  if (!value) return [];
  return String(value).split(',').map((item) => item.trim()).filter(Boolean);
}

async function handleApi(repo, method, path, body) {
  const url = new URL(path || '/api/commits', 'https://gitlane.local');
  const verb = String(method || 'GET').toUpperCase();
  if (verb === 'GET') {
    const query = url.searchParams;
    switch (url.pathname) {
      case '/api/health': {
        const info = await getRepoInfo(repo);
        return { ok: true, vscode: false, ...info };
      }
      case '/api/commits': {
        const branches = splitBranches(query.get('branches'));
        return getCommits(repo, {
          maxCommits: parseMax(query.get('max')),
          ...(branches.length ? { branches } : {}),
          showRemotes: query.get('remotes') !== '0',
          showStashes: query.get('stashes') !== '0',
          showTags: query.get('tags') !== '0'
        });
      }
      case '/api/details':
        return getCommitDetails(repo, query.get('hash') || '');
      case '/api/compare':
        return getCommitComparison(repo, query.get('from') || '', query.get('to') || '');
      case '/api/tag':
        return getTagDetails(repo, query.get('name') || '');
      case '/api/file': {
        const rev = query.get('rev') || '';
        const filePath = query.get('path') || '';
        const content = await getFileAtRevision(repo, rev, filePath);
        return { rev: rev || UNCOMMITTED, path: filePath, content };
      }
      case '/api/diff': {
        const status = query.get('status') || 'M';
        return getFileDiffSides(
          repo,
          status,
          query.get('from') || '',
          query.get('to') || '',
          query.get('oldPath') || '',
          query.get('newPath') || '',
          query.get('path') || ''
        );
      }
      default:
        break;
    }
  }
  if (verb === 'POST' && url.pathname === '/api/action') {
    const payload = body && typeof body === 'object' ? body : {};
    const action = typeof payload.action === 'string' ? payload.action : '';
    if (!action) throw new GitError('INVALID_ARGS', 'action is required');
    return runAction(repo, action, payload);
  }
  throw new GitError('NOT_FOUND', `Unknown API route: ${verb} ${url.pathname}`);
}

module.exports = { handleApi };
