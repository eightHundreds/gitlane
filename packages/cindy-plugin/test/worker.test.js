import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createRepo, git, removeRepo, WorkerClient } from './helpers.js';

describe('Node worker JSON-RPC', () => {
  let repo;
  let worker;
  let initialHash;
  let secondHash;
  let featureHash;

  before(async () => {
    repo = await createRepo('demo');
    initialHash = await git(repo, ['rev-parse', 'HEAD']);

    await fs.writeFile(path.join(repo, 'README.md'), '# demo\n\nsecond line\n');
    await git(repo, ['add', 'README.md']);
    await git(repo, ['commit', '-m', 'second commit']);
    secondHash = await git(repo, ['rev-parse', 'HEAD']);

    await git(repo, ['branch', 'feature', 'HEAD~1']);
    await git(repo, ['checkout', 'feature']);
    await fs.writeFile(path.join(repo, 'feature.txt'), 'feature work\n');
    await git(repo, ['add', 'feature.txt']);
    await git(repo, ['commit', '-m', 'feature commit']);
    featureHash = await git(repo, ['rev-parse', 'HEAD']);
    await git(repo, ['checkout', 'main']);

    await git(repo, ['tag', '-a', 'v1', '-m', 'version 1', initialHash]);
    await git(repo, ['update-ref', 'refs/remotes/origin/main', 'HEAD']);

    await fs.writeFile(path.join(repo, 'README.md'), '# demo\n\nstashed edit\n');
    await git(repo, ['stash', 'push', '-m', 'wip stash']);

    await fs.writeFile(path.join(repo, 'README.md'), '# demo\n\nworking edit\n');
    await fs.writeFile(path.join(repo, 'notes.txt'), 'untracked note\n');

    worker = new WorkerClient();
  });

  after(async () => {
    if (worker) await worker.close();
    await removeRepo(repo);
  });

  it('answers ping', async () => {
    assert.deepEqual(await worker.request('gitlane/ping'), { ok: true });
  });

  it('resolves a nested path to the repository root', async () => {
    const nested = path.join(repo, 'subdir');
    await fs.mkdir(nested, { recursive: true });
    const result = await worker.request('gitlane/resolveRepo', { path: nested });
    assert.equal(result.repo, repo);
  });

  it('rejects a non-repository path with NOT_A_REPO', async () => {
    await assert.rejects(
      () => worker.request('gitlane/resolveRepo', { path: path.join(repo, 'does-not-exist') }),
      (error) => error.code === 'NOT_A_REPO'
    );
  });

  it('returns commits, refs, stashes, uncommitted row and graph layout', async () => {
    const state = await worker.request('gitlane/state', { repo, maxCommits: 200 });
    assert.equal(state.repo, repo);
    assert.equal(state.branch, 'main');
    assert.equal(state.head, secondHash);
    assert.equal(state.detached, false);
    assert.ok(state.uncommitted >= 2);
    assert.deepEqual(state.branches.sort(), ['feature', 'main']);
    assert.ok(state.commits.some((commit) => commit.hash === secondHash));
    assert.ok(state.commits.some((commit) => commit.hash === featureHash));
    assert.equal(state.commits[0].hash, '*');
    assert.equal(state.layout.vertices.length, state.commits.length);

    const stashRow = state.commits.find((commit) => commit.stash);
    assert.ok(stashRow, 'stash row should be inserted');
    assert.equal(stashRow.stash.selector, 'stash@{0}');
    assert.equal(stashRow.parents[0], secondHash);

    const second = state.commits.find((commit) => commit.hash === secondHash);
    assert.ok(second.heads.includes('main'));
    assert.ok(second.remotes.some((remote) => remote.name === 'origin/main'));
    const initial = state.commits.find((commit) => commit.hash === initialHash);
    assert.ok(initial.tags.some((tag) => tag.name === 'v1' && tag.annotated));
  });

  it('limits the number of commits and reports more availability', async () => {
    const state = await worker.request('gitlane/state', { repo, maxCommits: 1 });
    assert.equal(state.maxCommits, 1);
    assert.equal(state.moreCommitsAvailable, true);
    const commitsOnly = state.commits.filter((commit) => commit.hash !== '*');
    assert.equal(commitsOnly.length, 1);
  });

  it('filters history by branch and reports a missing branch', async () => {
    const state = await worker.request('gitlane/state', { repo, branch: 'feature' });
    assert.ok(state.commits.some((commit) => commit.hash === featureHash));
    assert.ok(!state.commits.some((commit) => commit.hash === secondHash));
    await assert.rejects(
      () => worker.request('gitlane/state', { repo, branch: 'no-such-branch' }),
      (error) => error.code === 'BRANCH_NOT_FOUND'
    );
  });

  it('returns commit details with file changes', async () => {
    const details = await worker.request('gitlane/details', { repo, hash: secondHash });
    assert.equal(details.hash, secondHash);
    assert.equal(details.author, 'Gitlane Test');
    assert.match(details.body, /second commit/);
    assert.deepEqual(details.parents, [initialHash]);
    assert.equal(details.fromHash, initialHash);
    assert.equal(details.toHash, secondHash);
    const readme = details.fileChanges.find((change) => change.newFilePath === 'README.md');
    assert.ok(readme);
    assert.equal(readme.type, 'M');
    assert.ok(readme.additions >= 1);
  });

  it('returns uncommitted details including untracked files', async () => {
    const details = await worker.request('gitlane/details', { repo, hash: '*' });
    assert.equal(details.hash, '*');
    assert.equal(details.fromHash, secondHash);
    assert.equal(details.toHash, '*');
    const untracked = details.fileChanges.find((change) => change.newFilePath === 'notes.txt');
    assert.ok(untracked);
    assert.equal(untracked.type, 'U');
  });

  it('returns a unified diff for a commit file', async () => {
    const details = await worker.request('gitlane/details', { repo, hash: secondHash });
    const readme = details.fileChanges.find((change) => change.newFilePath === 'README.md');
    const diff = await worker.request('gitlane/diff', {
      repo,
      status: readme.type,
      fromHash: details.fromHash,
      toHash: details.toHash,
      oldPath: readme.oldFilePath,
      newPath: readme.newFilePath
    });
    assert.equal(diff.truncated, false);
    assert.match(diff.patch, /\+second line/);
    assert.match(diff.patch, /diff --git/);
  });

  it('synthesizes a diff for an untracked file', async () => {
    const diff = await worker.request('gitlane/diff', {
      repo,
      status: 'U',
      fromHash: secondHash,
      toHash: '*',
      oldPath: 'notes.txt',
      newPath: 'notes.txt'
    });
    assert.match(diff.patch, /\+untracked note/);
    assert.match(diff.patch, /new file mode/);
  });

  it('rejects invalid revisions and unknown methods', async () => {
    await assert.rejects(
      () => worker.request('gitlane/details', { repo, hash: '--help' }),
      (error) => error.code === 'INVALID_REV'
    );
    await assert.rejects(
      () => worker.request('gitlane/unknown', {}),
      (error) => error.code === 'UNKNOWN_METHOD'
    );
  });

  it('serves the Gitlane UI API routes through gitlane/api', async () => {
    const api = (pathValue, method = 'GET', body = {}) => worker.request('gitlane/api', { repo, method, path: pathValue, body });

    const health = await api('/api/health');
    assert.equal(health.ok, true);
    assert.equal(health.repo, repo);
    assert.equal(health.branch, 'main');

    const commits = await api('/api/commits?max=10&remotes=0&tags=0&stashes=0');
    assert.equal(commits.repo, repo);
    assert.equal(commits.branch, 'main');
    assert.equal(commits.head, secondHash);
    assert.ok(commits.maxCommits <= 10);
    assert.ok(commits.commits.some((commit) => commit.hash === secondHash));
    assert.ok(commits.layout.vertices.length === commits.commits.length);
    assert.equal('uncommitted' in commits, false);

    const details = await api(`/api/details?hash=${secondHash}`);
    assert.equal(details.hash, secondHash);
    assert.ok(details.fileChanges.some((change) => change.newFilePath === 'README.md'));

    const compare = await api(`/api/compare?from=${initialHash}&to=${secondHash}`);
    assert.equal(compare.fromHash, initialHash);
    assert.equal(compare.toHash, secondHash);
    assert.ok(compare.fileChanges.some((change) => change.newFilePath === 'README.md'));

    const tag = await api('/api/tag?name=v1');
    assert.equal(tag.name, 'v1');
    assert.equal(tag.annotated, true);
    assert.equal(tag.commitHash, initialHash);
    assert.match(tag.message, /version 1/);

    const file = await api(`/api/file?rev=${secondHash}&path=README.md`);
    assert.equal(file.rev, secondHash);
    assert.equal(file.path, 'README.md');
    assert.match(file.content, /second line/);

    const working = await api('/api/file?rev=&path=README.md');
    assert.equal(working.rev, '*');
    assert.match(working.content, /working edit/);

    const diff = await api(`/api/diff?status=M&from=${initialHash}&to=${secondHash}&oldPath=README.md&newPath=README.md&path=README.md`);
    assert.equal(diff.status, 'M');
    assert.equal(diff.left.path, 'README.md');
    assert.ok(!diff.left.content.includes('second line'));
    assert.ok(diff.right.content.includes('second line'));

    const created = await api('/api/action', 'POST', { action: 'createBranch', name: 'api-test', commitHash: secondHash, checkout: false });
    assert.equal(created.branch, 'main');
    const afterCreate = await api('/api/commits?max=5');
    assert.ok(afterCreate.branches.includes('api-test'));
    const removed = await api('/api/action', 'POST', { action: 'deleteBranch', name: 'api-test', force: true });
    assert.equal(removed.branch, 'main');
    const afterDelete = await api('/api/commits?max=5');
    assert.ok(!afterDelete.branches.includes('api-test'));

    await assert.rejects(
      () => api('/api/action', 'POST', { action: 'no-such-action' }),
      (error) => error.code === 'INVALID_ARGS'
    );
    await assert.rejects(
      () => api('/api/commits', 'PUT'),
      (error) => error.code === 'NOT_FOUND'
    );
  });

  it('handles an empty repository with an unborn branch', async () => {
    const empty = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'gitlane-cindy-unborn-')));
    try {
      await git(empty, ['init']);
      await git(empty, ['symbolic-ref', 'HEAD', 'refs/heads/main']);
      await git(empty, ['config', 'user.name', 'Gitlane Test']);
      await git(empty, ['config', 'user.email', 'gitlane@example.com']);
      const state = await worker.request('gitlane/state', { repo: empty });
      assert.equal(state.head, null);
      assert.equal(state.commits.length, 0);
      await fs.writeFile(path.join(empty, 'first.txt'), 'first\n');
      const withUncommitted = await worker.request('gitlane/state', { repo: empty });
      assert.equal(withUncommitted.commits[0].hash, '*');
      const details = await worker.request('gitlane/details', { repo: empty, hash: '*' });
      assert.equal(details.fromHash, null);
      assert.ok(details.fileChanges.some((change) => change.newFilePath === 'first.txt'));
    } finally {
      await removeRepo(empty);
    }
  });
});
