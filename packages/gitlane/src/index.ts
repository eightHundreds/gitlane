/**
 * Public programmatic API for gitlane.
 *
 * Consumers (e.g. `packages/alma-plugin`) embed the commit-graph server:
 *
 * ```ts
 * import { listenGitGraph, resolveRepo } from 'gitlane';
 *
 * const repo = await resolveRepo(process.cwd());
 * const listening = await listenGitGraph({ repo, port: 0 });
 * console.log(listening.url);
 * ```
 */

export {
	createGitGraphServer,
	listenGitGraph,
	formatListenUrl,
	monacoMinDir,
	mutationAllowed,
	allowedWriteOrigins,
	MAX_WRITE_BODY
} from './server.js';

export {
	resolveRepo,
	getRepoInfo,
	getCommits,
	getCommitDetails,
	getCommitComparison,
	getFileAtRevision,
	getFileDiffSides,
	getTagDetails,
	UNCOMMITTED,
	GitError
} from './git.js';

export type {
	FileChange,
	StashMeta,
	Commit,
	StashRecord,
	GraphPoint,
	GraphLine,
	GraphLayout,
	CommitDetails,
	ActionParams
} from './types.js';
