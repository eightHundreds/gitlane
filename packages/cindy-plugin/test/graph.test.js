import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const graph = require('../node/graph.cjs');

function commit(hash, parents, extra = {}) {
  return {
    hash,
    parents,
    author: 'Test',
    email: 'test@example.com',
    date: 100,
    message: `commit ${hash}`,
    ...extra
  };
}

describe('graph layout', () => {
  it('lays out a linear history on one lane with the head marked current', () => {
    const commits = [commit('c3', ['c2']), commit('c2', ['c1']), commit('c1', [])];
    const layout = graph.layoutGraph(commits, 'c3');
    assert.equal(layout.vertices.length, 3);
    assert.equal(layout.laneCount, 1);
    assert.deepEqual(layout.vertices.map((v) => v.x), [0, 0, 0]);
    assert.equal(layout.vertices[0].isCurrent, true);
    assert.equal(layout.vertices[1].isCurrent, false);
    assert.ok(layout.branches.length >= 1);
    assert.equal(layout.graphWidth, 32);
  });

  it('allocates a second lane for a merge parent and keeps vertices connected', () => {
    const commits = [
      commit('m', ['a', 'b']),
      commit('a', ['root']),
      commit('b', ['root']),
      commit('root', [])
    ];
    const layout = graph.layoutGraph(commits, 'm');
    assert.equal(layout.vertices.length, 4);
    assert.ok(layout.laneCount >= 2);
    assert.equal(layout.vertices[0].x, 0);
    assert.equal(layout.vertices[2].x, 1);
    assert.equal(layout.vertices[3].x, 0);
    assert.ok(layout.graphWidth > 32);
    const lines = layout.branches.flatMap((branch) => branch.lines);
    assert.ok(lines.some((line) => line.p1.x !== line.p2.x), 'merge should have a crossing segment');
    assert.ok(lines.every((line) => Number.isInteger(line.p1.y) && Number.isInteger(line.p2.y)));
  });

  it('handles an empty repository layout', () => {
    const layout = graph.emptyLayout();
    assert.deepEqual(layout.vertices, []);
    assert.deepEqual(layout.branches, []);
    assert.equal(layout.laneCount, 0);
    assert.equal(layout.graphWidth, 32);
  });

  it('prepends the uncommitted row and marks it uncommitted', () => {
    const log = [commit('b', ['a']), commit('a', [])];
    const uncommitted = graph.uncommittedCommit('b', 2, 200);
    const { commits, layout } = graph.assembleCommitGraph(log, [], uncommitted, { head: 'b', heads: [], tags: [], remotes: [] }, true, true);
    assert.equal(commits.length, 3);
    assert.equal(commits[0].hash, '*');
    assert.equal(commits[0].uncommittedCount, 2);
    assert.equal(layout.vertices[0].isCommitted, false);
    assert.equal(layout.vertices[0].isCurrent, false);
    assert.equal(layout.vertices[1].isCurrent, true);
  });

  it('marks the uncommitted row current when there is no HEAD', () => {
    const uncommitted = graph.uncommittedCommit(null, 1, 200);
    const { commits, layout } = graph.assembleCommitGraph([], [], uncommitted, { head: null, heads: [], tags: [], remotes: [] }, true, true);
    assert.equal(commits.length, 1);
    assert.equal(layout.vertices[0].isCurrent, true);
    assert.equal(layout.vertices[0].isCommitted, false);
  });

  it('inserts stash rows immediately above their base commit', () => {
    const log = [commit('b', ['a']), commit('a', [])];
    const stash = {
      hash: 's',
      selector: 'stash@{0}',
      baseHash: 'b',
      date: 150,
      author: 'Test',
      email: 'test@example.com',
      message: 'WIP'
    };
    const out = graph.insertStashes(log, [stash], null);
    assert.deepEqual(out.map((item) => item.hash), ['s', 'b', 'a']);
    assert.equal(out[0].stash.selector, 'stash@{0}');
    assert.deepEqual(out[0].parents, ['b']);
  });

  it('attaches heads, tags and remote refs to matching commits', () => {
    const log = [commit('b', ['a']), commit('a', [])];
    const refs = {
      head: 'b',
      heads: [{ hash: 'b', name: 'main' }, { hash: 'a', name: 'feature' }],
      tags: [{ hash: 'a', name: 'v1', annotated: true }],
      remotes: [{ hash: 'b', name: 'origin/main' }]
    };
    const { commits } = graph.assembleCommitGraph(log, [], null, refs, true, true);
    assert.deepEqual(commits[0].heads, ['main']);
    assert.deepEqual(commits[0].remotes, [{ name: 'origin/main', remote: 'origin' }]);
    assert.deepEqual(commits[1].heads, ['feature']);
    assert.deepEqual(commits[1].tags, [{ name: 'v1', annotated: true }]);
  });
});
