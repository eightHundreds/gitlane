import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { layoutGraph } from '../dist/layout.js';
import { layoutHasParentEdge } from './helpers.js';

function assertValidGraphLayout(commits, layout, label = '') {
	const prefix = label ? `[${label}] ` : '';
	assert.equal(layout.vertices.length, commits.length, `${prefix}vertex count mismatch`);
	const lookup = Object.fromEntries(commits.map((c, i) => [c.hash, i]));
	const vertexAt = new Map();
	for (let i = 0; i < layout.vertices.length; i++) {
		const v = layout.vertices[i];
		assert.equal(v.id, i, `${prefix}vertex id mismatch at ${i}`);
		assert.ok(v.x >= 0 && v.x < layout.laneCount, `${prefix}vertex ${i} x=${v.x} out of range 0..${layout.laneCount - 1}`);
		const key = `${v.x},${i}`;
		assert.ok(!vertexAt.has(key), `${prefix}duplicate vertex at (${key})`);
		vertexAt.set(key, i);
	}

	assert.ok(
		layout.graphWidth >= 2 * layout.grid.offsetX + Math.max(0, layout.laneCount - 1) * layout.grid.x,
		`${prefix}graphWidth ${layout.graphWidth} too narrow for ${layout.laneCount} lanes`
	);

	// Check every segment's bounds, direction, curve span, and vertex non-collision.
	for (const branch of layout.branches) {
		for (const line of branch.lines) {
			const { p1, p2 } = line;
			assert.ok(p1.x >= 0 && p1.x < layout.laneCount, `${prefix}p1.x=${p1.x} out of range`);
			assert.ok(p2.x >= 0 && p2.x < layout.laneCount, `${prefix}p2.x=${p2.x} out of range`);
			assert.ok(p1.y >= 0 && p1.y < commits.length, `${prefix}p1.y=${p1.y} out of range`);
			assert.ok(p2.y >= 0 && p2.y < commits.length, `${prefix}p2.y=${p2.y} out of range`);
			assert.ok(p1.y < p2.y, `${prefix}segment must go downward: (${p1.x},${p1.y})->(${p2.x},${p2.y})`);
			if (p1.x !== p2.x) {
				assert.equal(
					p2.y,
					p1.y + 1,
					`${prefix}curved segment must span exactly 1 row: (${p1.x},${p1.y})->(${p2.x},${p2.y})`
				);
			} else {
				for (let y = p1.y + 1; y < p2.y; y++) {
					assert.ok(
						!vertexAt.has(`${p1.x},${y}`),
						`${prefix}vertical line (${p1.x},${p1.y})->(${p2.x},${p2.y}) collides with vertex ${vertexAt.get(`${p1.x},${y}`)} at (${p1.x},${y})`
					);
				}
			}
		}
	}

	// Verify every in-graph parent edge has a directed 2D path in a single branch colour
	// that never passes through an unrelated vertex.
	for (let i = 0; i < commits.length; i++) {
		const seenParents = new Set();
		for (const pHash of commits[i].parents || []) {
			const pi = lookup[pHash];
			if (typeof pi !== 'number' || pi <= i || seenParents.has(pHash)) continue;
			seenParents.add(pHash);

			const startKey = `${layout.vertices[i].x},${i}`;
			const endKey = `${layout.vertices[pi].x},${pi}`;
			let found = false;

			for (const branch of layout.branches) {
				// Expand vertical segments into unit steps so merges onto a vertical line at intermediate rows connect.
				const adj = new Map();
				const addEdge = (a, b) => {
					let set = adj.get(a);
					if (!set) {
						set = new Set();
						adj.set(a, set);
					}
					set.add(b);
				};
				for (const line of branch.lines) {
					if (line.p1.x === line.p2.x) {
						for (let y = line.p1.y; y < line.p2.y; y++) {
							addEdge(`${line.p1.x},${y}`, `${line.p1.x},${y + 1}`);
						}
					} else {
						addEdge(`${line.p1.x},${line.p1.y}`, `${line.p2.x},${line.p2.y}`);
					}
				}
				const visited = new Set([startKey]);
				const stack = [startKey];
				while (stack.length) {
					const cur = stack.pop();
					if (cur === endKey) {
						found = true;
						break;
					}
					for (const nxt of adj.get(cur) || []) {
						if (visited.has(nxt)) continue;
						// Intermediate point must not be an unrelated vertex.
						if (nxt !== endKey && vertexAt.has(nxt)) continue;
						visited.add(nxt);
						stack.push(nxt);
					}
				}
				if (found) break;
			}
			assert.ok(
				found,
				`${prefix}missing collision-free single-colour 2D path from commit ${i} (${commits[i].hash}) at (${startKey}) to parent ${pi} (${pHash}) at (${endKey})`
			);
		}

		// Stash must sit on its own lane and colour separate from its in-graph base.
		if (commits[i].stash && commits[i].parents?.length) {
			const bi = lookup[commits[i].parents[0]];
			if (typeof bi === 'number' && bi > i) {
				assert.notEqual(
					layout.vertices[i].x,
					layout.vertices[bi].x,
					`${prefix}stash ${i} must not share lane ${layout.vertices[bi].x} with its base ${bi}`
				);
				assert.notEqual(
					layout.vertices[i].colour,
					layout.vertices[bi].colour,
					`${prefix}stash ${i} must not share colour with its base ${bi}`
				);
			}
		}
	}
}

describe('layoutGraph (pure DAG)', () => {
	it('assigns multiple lanes, matching merge-branch colour, and clean parent edges for branch+merge', () => {
		const commits = [
			{ hash: 'm', parents: ['t', 'f'] },
			{ hash: 't', parents: ['i'] },
			{ hash: 'f', parents: ['i'] },
			{ hash: 'i', parents: [] }
		];
		const layout = layoutGraph(commits, { head: 'm' });
		assertValidGraphLayout(commits, layout, 'branch+merge');
		assert.ok(layout.laneCount > 1);
		assert.equal(layout.vertices.length, 4);
		assert.ok(layout.vertices[0].isCurrent);
		assert.ok(layoutHasParentEdge(layout, 0, 1));
		assert.ok(layoutHasParentEdge(layout, 0, 2));
		assert.ok(layoutHasParentEdge(layout, 1, 3));
		assert.ok(layoutHasParentEdge(layout, 2, 3));

		// Merge-out edge m -> f should use f's branch colour and lockedFirst = true.
		const fColour = layout.vertices[2].colour;
		assert.notEqual(fColour, layout.vertices[0].colour);
		const fBranch = layout.branches.find((b) => b.colour === fColour);
		assert.ok(fBranch);
		const branchOut = fBranch.lines.find((l) => l.p1.y === 0 && l.p2.y === 1);
		const mergeIn = fBranch.lines.find((l) => l.p1.y === 2 && l.p2.y === 3);
		assert.equal(branchOut?.lockedFirst, true);
		assert.equal(mergeIn?.lockedFirst, false);
	});

	it('places a stash on a side lane while keeping its HEAD base on lane 0', () => {
		const commits = [
			{ hash: 's', parents: ['b'], stash: { selector: 'stash@{0}', baseHash: 'b' } },
			{ hash: 'b', parents: ['a'] },
			{ hash: 'a', parents: [] }
		];
		const layout = layoutGraph(commits, { head: 'b' });
		assertValidGraphLayout(commits, layout, 'single-stash-on-head');
		assert.equal(layout.vertices[0].isStash, true);
		assert.equal(layout.vertices[1].isStash, false);
		assert.equal(layout.vertices[1].x, 0, 'base commit should stay on lane 0');
		assert.equal(layout.vertices[2].x, 0, 'base parent should stay on lane 0');
		assert.equal(layout.vertices[0].x, 1, 'stash should sit on side lane 1');
		assert.ok(layoutHasParentEdge(layout, 0, 1));
	});

	it('handles multiple stashes on the same base without crossing or lane stealing', () => {
		const commits = [
			{ hash: 's0', parents: ['b'], stash: { selector: 'stash@{0}', baseHash: 'b' } },
			{ hash: 's1', parents: ['b'], stash: { selector: 'stash@{1}', baseHash: 'b' } },
			{ hash: 'b', parents: ['a'] },
			{ hash: 'a', parents: [] }
		];
		const layout = layoutGraph(commits, { head: 'b' });
		assertValidGraphLayout(commits, layout, 'multi-stash-on-head');
		assert.equal(layout.vertices[2].x, 0);
		assert.equal(layout.vertices[3].x, 0);
		assert.notEqual(layout.vertices[0].x, 0);
		assert.notEqual(layout.vertices[1].x, 0);
		assert.notEqual(layout.vertices[0].x, layout.vertices[1].x);
	});

	it('does not let a stash hijack a right-side branch base when lane 0 is free', () => {
		const commits = [
			{ hash: 'm1', parents: ['m0'] },
			{ hash: 'c', parents: ['b'] },
			{ hash: 'm0', parents: [] },
			{ hash: 's', parents: ['b'], stash: { selector: 'stash@{0}', baseHash: 'b' } },
			{ hash: 'b', parents: ['a'] },
			{ hash: 'a', parents: [] }
		];
		const layout = layoutGraph(commits, { head: 'm1' });
		assertValidGraphLayout(commits, layout, 'stash-free-lane-0');
		// c -> b -> a must stay straight on lane 1; s must not steal b onto lane 0.
		assert.equal(layout.vertices[1].x, 1);
		assert.equal(layout.vertices[4].x, 1);
		assert.equal(layout.vertices[5].x, 1);
		assert.equal(layout.vertices[4].colour, layout.vertices[1].colour);
		assert.equal(layout.vertices[3].x, 0);
	});

	it('handles uncommitted node plus stash on HEAD cleanly', () => {
		const commits = [
			{ hash: '*', parents: ['b'] },
			{ hash: 's', parents: ['b'], stash: { selector: 'stash@{0}', baseHash: 'b' } },
			{ hash: 'b', parents: ['a'] },
			{ hash: 'a', parents: [] }
		];
		const layout = layoutGraph(commits, { head: 'b' });
		assertValidGraphLayout(commits, layout, 'uncommitted-plus-stash');
		assert.equal(layout.vertices[0].x, 0);
		assert.equal(layout.vertices[0].isCommitted, false);
		assert.equal(layout.vertices[2].x, 0);
		assert.equal(layout.vertices[1].x, 1);
		const lane0 = layout.branches.find((b) => b.colour === layout.vertices[0].colour);
		assert.ok(lane0.lines.some((l) => l.p1.y === 0 && l.p2.y === 2 && l.isCommitted === false));
		assert.ok(lane0.lines.some((l) => l.p1.y === 2 && l.p2.y === 3 && l.isCommitted === true));
	});

	it('routes diverging branches without curving through unrelated commits', () => {
		const commits = [
			{ hash: 'm2', parents: ['m1'] },
			{ hash: 'f1', parents: ['base'] },
			{ hash: 'm1', parents: ['base'] },
			{ hash: 'base', parents: [] }
		];
		const layout = layoutGraph(commits, { head: 'm2' });
		assertValidGraphLayout(commits, layout, 'diverging-branches');
		// f1 (1,1) must drop vertically to (1,2) and then curve to base (0,3), never touching m1 at (0,2).
		const fBranch = layout.branches.find((b) => b.colour === layout.vertices[1].colour);
		assert.ok(fBranch.lines.some((l) => l.p1.x === 1 && l.p1.y === 1 && l.p2.x === 1 && l.p2.y === 2));
		assert.ok(fBranch.lines.some((l) => l.p1.x === 1 && l.p1.y === 2 && l.p2.x === 0 && l.p2.y === 3 && l.lockedFirst === false));
	});

	it('does not reuse the lane of a filtered-out uncommitted row', () => {
		// Branch filter hides HEAD ('h'), so the working-tree row has no in-graph parent.
		const commits = [
			{ hash: '*', parents: ['h'] },
			{ hash: 'f1', parents: ['base'] },
			{ hash: 'base', parents: [] }
		];
		const layout = layoutGraph(commits, { head: 'h' });
		assertValidGraphLayout(commits, layout, 'filtered-uncommitted');
		assert.equal(layout.vertices[0].x, 0);
		assert.equal(layout.vertices[1].x, 1);
		// The working-tree lane must stay empty below the detached row: no dashed
		// line down to the first commit and no false edge into it.
		for (const branch of layout.branches) {
			for (const line of branch.lines) {
				assert.ok(
					!(line.p1.x === 0 && line.p1.y === 0),
					`filtered-uncommitted: false edge leaving the working-tree row (${JSON.stringify(line)})`
				);
			}
		}
	});

	it('handles criss-cross merges, 1-commit diamonds, and octopus merges', () => {
		const crissCross = [
			{ hash: 'a', parents: ['c', 'd'] },
			{ hash: 'b', parents: ['d', 'c'] },
			{ hash: 'c', parents: ['r'] },
			{ hash: 'd', parents: ['r'] },
			{ hash: 'r', parents: [] }
		];
		assertValidGraphLayout(crissCross, layoutGraph(crissCross, { head: 'a' }), 'criss-cross');

		const diamond = [
			{ hash: 'm', parents: ['t', 'p'] },
			{ hash: 't', parents: ['p'] },
			{ hash: 'p', parents: [] }
		];
		assertValidGraphLayout(diamond, layoutGraph(diamond, { head: 'm' }), '1-commit-diamond');

		const octopus = [
			{ hash: 'o', parents: ['p1', 'p2', 'p3', 'p4'] },
			{ hash: 'p1', parents: ['r'] },
			{ hash: 'p2', parents: ['r'] },
			{ hash: 'p3', parents: ['r'] },
			{ hash: 'p4', parents: ['r'] },
			{ hash: 'r', parents: [] }
		];
		assertValidGraphLayout(octopus, layoutGraph(octopus, { head: 'o' }), 'octopus');
	});

	it('handles uncommitted HEAD merged by another branch, orphan roots, duplicate parents, and in-log stash', () => {
		const uncommMerged = [
			{ hash: '*', parents: ['h'] },
			{ hash: 'b', parents: ['b1', 'h'] },
			{ hash: 'b1', parents: ['r'] },
			{ hash: 'h', parents: ['r'] },
			{ hash: 'r', parents: [] }
		];
		assertValidGraphLayout(uncommMerged, layoutGraph(uncommMerged, { head: 'h' }), 'uncommitted-merged');

		const orphans = [
			{ hash: '*', parents: ['outside'] },
			{ hash: 'a', parents: [] },
			{ hash: 'b', parents: [] },
			{ hash: 'c', parents: ['d', 'd'] },
			{ hash: 'd', parents: [] }
		];
		assertValidGraphLayout(orphans, layoutGraph(orphans, { head: null }), 'orphans-and-dup-parents');

		const inLogStash = [
			{ hash: 's', parents: ['f'], stash: { selector: 'stash@{0}', baseHash: 'f' } },
			{ hash: 'm', parents: ['t', 'f'] },
			{ hash: 't', parents: ['r'] },
			{ hash: 'f', parents: ['r'] },
			{ hash: 'r', parents: [] }
		];
		assertValidGraphLayout(inLogStash, layoutGraph(inLogStash, { head: 'm' }), 'in-log-stash-above-merge');
	});

	it('satisfies all layout invariants across 200 seeded random DAGs with merges, stashes, and uncommitted nodes', () => {
		let seed = 0x5eed1234;
		const rand = () => {
			seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
			return seed / 0x100000000;
		};
		const randInt = (max) => Math.floor(rand() * max);

		for (let trial = 0; trial < 200; trial++) {
			const baseCount = 1 + randInt(20);
			const log = [];
			for (let i = 0; i < baseCount; i++) {
				const hash = `c${i}`;
				const parents = [];
				if (i < baseCount - 1) {
					const roll = rand();
					const parentCount = roll < 0.1 ? 0 : roll < 0.72 ? 1 : roll < 0.94 ? 2 : 3;
					for (let p = 0; p < parentCount; p++) {
						const pi = i + 1 + randInt(Math.min(6, baseCount - 1 - i));
						const ph = `c${pi}`;
						if (!parents.includes(ph)) parents.push(ph);
					}
				}
				log.push({ hash, parents, stash: null });
			}

			// Insert 0..4 stashes immediately above random base commits.
			const stashCount = randInt(5);
			const stashesByBase = new Map();
			for (let s = 0; s < stashCount; s++) {
				const base = log[randInt(log.length)].hash;
				if (!stashesByBase.has(base)) stashesByBase.set(base, []);
				stashesByBase.get(base).push({
					hash: `s${s}`,
					parents: [base],
					stash: { selector: `stash@{${s}}`, baseHash: base }
				});
			}

			const commits = [];
			const head = log[randInt(log.length)].hash;
			if (rand() < 0.4) {
				commits.push({ hash: '*', parents: [head], stash: null });
			}
			for (const c of log) {
				for (const s of stashesByBase.get(c.hash) || []) commits.push(s);
				commits.push(c);
			}

			const layout = layoutGraph(commits, { head });
			assertValidGraphLayout(commits, layout, `fuzz-${trial}`);
		}
	});
});
