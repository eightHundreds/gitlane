'use strict';

const UNCOMMITTED = '*';
const DEFAULT_MAX_COMMITS = 300;
const MAX_COMMITS = 10000;

const GRAPH_COLOURS = [
  '#2563eb',
  '#db2777',
  '#16a34a',
  '#ea580c',
  '#7c3aed',
  '#dc2626',
  '#0891b2',
  '#c026d3',
  '#65a30d',
  '#c2410c',
  '#4f46e5',
  '#ca8a04'
];

const GRAPH_GRID = { x: 16, y: 24, offsetX: 16, offsetY: 12 };

function commitRow(fields) {
  const row = { ...fields };
  row.parents = Array.isArray(row.parents) ? [...row.parents] : [];
  row.heads = Array.isArray(row.heads) ? [...row.heads] : [];
  row.tags = Array.isArray(row.tags) ? row.tags.map((tag) => ({ ...tag })) : [];
  row.remotes = Array.isArray(row.remotes) ? row.remotes.map((remote) => ({ ...remote })) : [];
  row.stash = row.stash ?? null;
  return row;
}

function stashMeta(stash) {
  return { selector: stash.selector, baseHash: stash.baseHash ?? null };
}

function stashCommit(stash) {
  return commitRow({
    hash: stash.hash,
    parents: stash.baseHash ? [stash.baseHash] : [],
    author: stash.author,
    email: stash.email,
    date: stash.date,
    message: stash.message,
    stash: stashMeta(stash)
  });
}

function insertStashes(logCommits, stashList, uncommitted) {
  const inLog = new Set(logCommits.map((commit) => commit.hash));
  const stashByHash = new Map(stashList.map((stash) => [stash.hash, stash]));
  const byBase = new Map();
  const baseOrder = [];
  for (const stash of stashList) {
    if (!stash.baseHash) continue;
    if (!byBase.has(stash.baseHash)) {
      byBase.set(stash.baseHash, []);
      baseOrder.push(stash.baseHash);
    }
    byBase.get(stash.baseHash).push(stash);
  }
  for (const base of baseOrder) {
    byBase.get(base).sort((left, right) => right.date - left.date);
  }

  const out = [];
  if (uncommitted) out.push(commitRow(uncommitted));
  for (const commit of logCommits) {
    for (const stash of byBase.get(commit.hash) || []) {
      if (inLog.has(stash.hash)) continue;
      out.push(stashCommit(stash));
    }
    const meta = stashByHash.get(commit.hash);
    if (meta) {
      const parents = meta.baseHash ? [meta.baseHash] : [];
      const row = commitRow(commit);
      row.parents = parents;
      row.stash = stashMeta(meta);
      out.push(row);
    } else {
      out.push(commitRow(commit));
    }
  }
  return out;
}

function attachRefs(commits, refs, showTags, showRemoteBranches) {
  const lookup = new Map(commits.map((commit, index) => [commit.hash, index]));
  for (const head of refs.heads || []) {
    const index = lookup.get(head.hash);
    if (index !== undefined) commits[index].heads.push(head.name);
  }
  if (showTags) {
    for (const tag of refs.tags || []) {
      const index = lookup.get(tag.hash);
      if (index !== undefined) commits[index].tags.push({ name: tag.name, annotated: Boolean(tag.annotated) });
    }
  }
  if (showRemoteBranches) {
    for (const remote of refs.remotes || []) {
      const index = lookup.get(remote.hash);
      if (index === undefined) continue;
      const slash = remote.name.indexOf('/');
      const remoteName = slash >= 0 ? remote.name.slice(0, slash) : null;
      commits[index].remotes.push({ name: remote.name, remote: remoteName });
    }
  }
  return commits;
}

function uncommittedCommit(head, count, now) {
  return commitRow({
    hash: UNCOMMITTED,
    parents: head ? [head] : [],
    author: '*',
    email: '',
    date: now,
    message: `Uncommitted Changes (${count})`,
    uncommittedCount: count
  });
}

function assembleCommitGraph(logCommits, stashList, uncommitted, refs, showTags, showRemoteBranches) {
  let commits = insertStashes(logCommits, stashList, uncommitted);
  commits = attachRefs(commits, refs, showTags, showRemoteBranches);
  return { commits, layout: layoutGraph(commits, refs.head ?? null) };
}

function emptyLayout() {
  return {
    vertices: [],
    branches: [],
    laneCount: 0,
    graphWidth: GRAPH_GRID.offsetX * 2,
    grid: { ...GRAPH_GRID },
    colours: [...GRAPH_COLOURS]
  };
}

function layoutGraph(commits, head) {
  if (commits.length === 0) return emptyLayout();
  const n = commits.length;
  const lookup = new Map(commits.map((commit, index) => [commit.hash, index]));
  const lanes = [];
  let nextColour = 0;
  const xOf = new Array(n);
  const colourOf = new Array(n);
  const order = [];
  const byColour = new Map();

  function addLine(colour, p1, p2, isCommitted, lockedFirst) {
    if (!byColour.has(colour)) {
      order.push(colour);
      byColour.set(colour, []);
    }
    byColour.get(colour).push({ p1, p2, isCommitted, lockedFirst });
  }

  function allocateLane(hash, isStash, fromY, isCommitted, hasPendingEdge) {
    let hole = -1;
    for (let i = 0; i < lanes.length; i++) {
      if (lanes[i].hash === null && !lanes[i].reserved) {
        hole = i;
        break;
      }
    }
    const colour = nextColour++;
    const entry = { hash, colour, isStash, fromY, isCommitted, hasPendingEdge, reserved: false };
    if (hole >= 0) {
      lanes[hole] = entry;
      return hole;
    }
    lanes.push(entry);
    return lanes.length - 1;
  }

  function freeLane(x) {
    lanes[x].hash = null;
    lanes[x].isStash = false;
    lanes[x].hasPendingEdge = false;
  }

  function findNonStashLane(hash) {
    for (let i = 0; i < lanes.length; i++) {
      if (lanes[i].hash !== null && lanes[i].hash === hash && !lanes[i].isStash) return i;
    }
    return -1;
  }

  function uniqueParents(raw, selfIdx) {
    const seen = new Set();
    const out = [];
    for (const parent of raw || []) {
      const parentIndex = lookup.get(parent);
      if (parentIndex !== undefined && parentIndex > selfIdx && !seen.has(parent)) {
        seen.add(parent);
        out.push(parent);
      }
    }
    return out;
  }

  for (let i = 0; i < n; i++) {
    const commit = commits[i];
    const isCommitted = commit.hash !== UNCOMMITTED;
    const isStash = Boolean(commit.stash);
    const parents = uniqueParents(commit.parents, i);

    if (isStash && parents.length > 0 && findNonStashLane(parents[0]) < 0) {
      allocateLane(parents[0], false, 0, true, false);
    }

    let x = -1;
    if (!isStash) x = findNonStashLane(commit.hash);
    if (x < 0) x = allocateLane(commit.hash, isStash, i, isCommitted, false);

    const primary = lanes[x];
    xOf[i] = x;
    colourOf[i] = primary.colour;

    if (primary.hash !== null && primary.hash === commit.hash && primary.hasPendingEdge && primary.fromY < i) {
      addLine(primary.colour, { x, y: primary.fromY }, { x, y: i }, primary.isCommitted, false);
    }

    for (let j = 0; j < lanes.length; j++) {
      if (j === x || lanes[j].hash === null || lanes[j].hash !== commit.hash) continue;
      const other = lanes[j];
      if (other.hasPendingEdge && other.fromY < i) {
        if (other.fromY < i - 1) {
          addLine(other.colour, { x: j, y: other.fromY }, { x: j, y: i - 1 }, other.isCommitted, false);
        }
        addLine(other.colour, { x: j, y: i - 1 }, { x, y: i }, other.isCommitted, false);
      }
      freeLane(j);
    }

    if (parents.length === 0) {
      freeLane(x);
      if (!isCommitted) lanes[x].reserved = true;
    } else {
      lanes[x].hash = parents[0];
      lanes[x].isStash = isStash;
      lanes[x].fromY = i;
      lanes[x].isCommitted = isCommitted;
      lanes[x].hasPendingEdge = true;

      for (let p = 1; p < parents.length; p++) {
        const parentHash = parents[p];
        const existing = findNonStashLane(parentHash);
        if (existing >= 0) {
          const target = lanes[existing];
          addLine(target.colour, { x, y: i }, { x: existing, y: i + 1 }, isCommitted, true);
          if (!target.hasPendingEdge) {
            target.hasPendingEdge = true;
            target.fromY = i + 1;
            target.isCommitted = isCommitted;
          } else if (!target.isCommitted && isCommitted && target.fromY < i + 1) {
            addLine(target.colour, { x: existing, y: target.fromY }, { x: existing, y: i + 1 }, false, false);
            target.fromY = i + 1;
            target.isCommitted = true;
          }
        } else {
          const m = allocateLane(parentHash, false, i + 1, isCommitted, true);
          addLine(lanes[m].colour, { x, y: i }, { x: m, y: i + 1 }, isCommitted, true);
        }
      }
    }
  }

  let maxX = 0;
  for (const x of xOf) if (x > maxX) maxX = x;
  for (const linesForColour of byColour.values()) {
    for (const line of linesForColour) {
      if (line.p1.x > maxX) maxX = line.p1.x;
      if (line.p2.x > maxX) maxX = line.p2.x;
    }
  }
  const laneCount = Math.max(1, maxX + 1);

  const vertices = commits.map((commit, index) => ({
    id: index,
    x: xOf[index],
    colour: colourOf[index],
    isCommitted: commit.hash !== UNCOMMITTED,
    isCurrent: (head !== null && commit.hash === head) || (head === null && index === 0 && commit.hash === UNCOMMITTED),
    isStash: Boolean(commit.stash)
  }));

  const branches = order.map((colour) => ({ colour, lines: byColour.get(colour) }));
  return {
    vertices,
    branches,
    laneCount,
    graphWidth: 2 * GRAPH_GRID.offsetX + Math.max(0, laneCount - 1) * GRAPH_GRID.x,
    grid: { ...GRAPH_GRID },
    colours: [...GRAPH_COLOURS]
  };
}

module.exports = {
  UNCOMMITTED,
  DEFAULT_MAX_COMMITS,
  MAX_COMMITS,
  GRAPH_COLOURS,
  GRAPH_GRID,
  commitRow,
  insertStashes,
  attachRefs,
  uncommittedCommit,
  assembleCommitGraph,
  layoutGraph,
  emptyLayout
};
