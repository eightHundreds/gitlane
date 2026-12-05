/**
 * Assign columns (lanes) and polyline segments for a newest-first commit DAG.
 */
import { GRAPH_COLOURS, GRAPH_GRID, UNCOMMITTED } from './constants.js';
import type { Commit, GraphLayout, GraphLine, GraphPoint } from './types.js';

type Lane = {
	hash: string | null;
	colour: number;
	isStash: boolean;
	fromY: number;
	isCommitted: boolean;
	hasPendingEdge: boolean;
	/** Lane is kept free for a detached row above; never reused by another commit. */
	reserved?: boolean;
};

function emptyLayout(): GraphLayout {
	return {
		vertices: [],
		branches: [],
		laneCount: 0,
		graphWidth: GRAPH_GRID.offsetX * 2,
		grid: { ...GRAPH_GRID },
		colours: GRAPH_COLOURS.slice()
	};
}

/**
 * @param {Array<{ hash: string, parents: string[], stash?: unknown }>} commits newest-first
 * @param {{ head?: string | null }} [opts]
 */
export function layoutGraph(commits: Pick<Commit, 'hash' | 'parents' | 'stash'>[], opts: { head?: string | null } = {}): GraphLayout {
	if (commits.length === 0) return emptyLayout();

	const head = opts.head ?? null;
	const n = commits.length;
	const lookup: Record<string, number> = Object.fromEntries(commits.map((c, i) => [c.hash, i]));
	const lanes: Lane[] = [];
	let nextColour = 0;
	const xOf = new Array<number>(n);
	const colourOf = new Array<number>(n);

	const linesByColour = new Map<number, GraphLine[]>();
	function addLine(
		colour: number,
		p1: GraphPoint,
		p2: GraphPoint,
		isCommitted: boolean,
		lockedFirst: boolean
	) {
		let lines = linesByColour.get(colour);
		if (!lines) {
			lines = [];
			linesByColour.set(colour, lines);
		}
		lines.push({ p1, p2, isCommitted, lockedFirst });
	}

	function allocateLane(
		hash: string | null,
		opts: { isStash?: boolean; fromY?: number; isCommitted?: boolean; hasPendingEdge?: boolean } = {}
	) {
		const isStash = Boolean(opts.isStash);
		const fromY = opts.fromY ?? 0;
		const isCommitted = opts.isCommitted ?? true;
		const hasPendingEdge = opts.hasPendingEdge ?? false;
		const hole = lanes.findIndex((l) => l.hash === null && !l.reserved);
		const colour = nextColour++;
		if (hole >= 0) {
			lanes[hole] = { hash, colour, isStash, fromY, isCommitted, hasPendingEdge };
			return hole;
		}
		lanes.push({ hash, colour, isStash, fromY, isCommitted, hasPendingEdge });
		return lanes.length - 1;
	}

	function freeLane(x: number) {
		lanes[x].hash = null;
		lanes[x].isStash = false;
		lanes[x].hasPendingEdge = false;
	}

	function findNonStashLane(hash: string) {
		return lanes.findIndex((l) => l.hash === hash && !l.isStash);
	}

	function uniqueInGraphParents(rawParents: string[] | undefined, selfIdx: number) {
		const seen = new Set<string>();
		const out: string[] = [];
		for (const p of rawParents || []) {
			const pi = lookup[p];
			if (typeof pi === 'number' && pi > selfIdx && !seen.has(p)) {
				seen.add(p);
				out.push(p);
			}
		}
		return out;
	}

	for (let i = 0; i < n; i++) {
		const commit = commits[i];
		const isCommitted = commit.hash !== UNCOMMITTED;
		const isStash = Boolean(commit.stash);
		const parents = uniqueInGraphParents(commit.parents, i);

		// Reserve a real lane for a stash's base commit before placing the stash
		// so the stash sits on its own side lane instead of taking the base's lane.
		if (isStash && parents.length > 0 && findNonStashLane(parents[0]) < 0) {
			allocateLane(parents[0], { isStash: false, hasPendingEdge: false });
		}

		let x = isStash ? -1 : findNonStashLane(commit.hash);
		if (x < 0) {
			x = allocateLane(commit.hash, { isStash, fromY: i, isCommitted, hasPendingEdge: false });
		}

		const primaryLane = lanes[x];
		xOf[i] = x;
		colourOf[i] = primaryLane.colour;

		// Finish the vertical edge arriving directly on lane x.
		if (primaryLane.hash === commit.hash && primaryLane.hasPendingEdge && primaryLane.fromY < i) {
			addLine(primaryLane.colour, { x, y: primaryLane.fromY }, { x, y: i }, primaryLane.isCommitted, false);
		}

		// Merge in any other lanes (side branches or stashes) that were targeting this commit.
		for (let j = 0; j < lanes.length; j++) {
			if (j === x || lanes[j].hash !== commit.hash) continue;
			const lane = lanes[j];
			if (lane.hasPendingEdge && lane.fromY < i) {
				if (lane.fromY < i - 1) {
					addLine(lane.colour, { x: j, y: lane.fromY }, { x: j, y: i - 1 }, lane.isCommitted, false);
				}
				addLine(lane.colour, { x: j, y: i - 1 }, { x, y: i }, lane.isCommitted, false);
			}
			freeLane(j);
		}

		// Continue down to parents.
		if (parents.length === 0) {
			freeLane(x);
			// A row with no in-graph parent (working tree shown while HEAD is
			// filtered out, or an orphan root) must not hand its lane to an
			// unrelated commit below; that would draw a false connection.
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
					const targetLane = lanes[existing];
					addLine(targetLane.colour, { x, y: i }, { x: existing, y: i + 1 }, isCommitted, true);
					if (!targetLane.hasPendingEdge) {
						targetLane.hasPendingEdge = true;
						targetLane.fromY = i + 1;
						targetLane.isCommitted = isCommitted;
					} else if (!targetLane.isCommitted && isCommitted && targetLane.fromY < i + 1) {
						addLine(
							targetLane.colour,
							{ x: existing, y: targetLane.fromY },
							{ x: existing, y: i + 1 },
							false,
							false
						);
						targetLane.fromY = i + 1;
						targetLane.isCommitted = true;
					}
				} else {
					const m = allocateLane(parentHash, {
						isStash: false,
						fromY: i + 1,
						isCommitted,
						hasPendingEdge: true
					});
					addLine(lanes[m].colour, { x, y: i }, { x: m, y: i + 1 }, isCommitted, true);
				}
			}
		}
	}

	let maxX = 0;
	for (const x of xOf) if (x > maxX) maxX = x;
	for (const lines of linesByColour.values()) {
		for (const line of lines) {
			if (line.p1.x > maxX) maxX = line.p1.x;
			if (line.p2.x > maxX) maxX = line.p2.x;
		}
	}
	const laneCount = Math.max(1, maxX + 1);

	const vertices = commits.map((c, i) => ({
		id: i,
		x: xOf[i],
		colour: colourOf[i],
		isCommitted: c.hash !== UNCOMMITTED,
		isCurrent:
			(head !== null && c.hash === head) ||
			(head === null && i === 0 && c.hash === UNCOMMITTED),
		isStash: Boolean(c.stash)
	}));

	const branches = [];
	for (const [colour, lines] of linesByColour) {
		branches.push({ colour, lines });
	}

	return {
		vertices,
		branches,
		laneCount,
		graphWidth: 2 * GRAPH_GRID.offsetX + Math.max(0, laneCount - 1) * GRAPH_GRID.x,
		grid: { ...GRAPH_GRID },
		colours: GRAPH_COLOURS.slice()
	};
}
