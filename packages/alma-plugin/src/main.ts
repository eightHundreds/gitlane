import path from 'node:path';
import type { Disposable, PluginActivation, PluginContext, QuickPickItem, StatusBarItem } from 'alma-plugin-api';
import { z } from 'zod';
import { AlmaApiClient, message, type AlmaWorkspace } from './alma-client.js';
import {
	GitlaneServerManager,
	getRepoInfo,
	resolveRepo,
	type PluginLogger
} from './server-manager.js';

export const PLUGIN_ID = 'gitlane-sidebar';

/** Command ids are `<pluginId>.<shortName>` because Alma prefixes them. */
export const COMMAND_IDS = {
	open: `${PLUGIN_ID}.open`,
	openRepo: `${PLUGIN_ID}.openRepo`,
	refresh: `${PLUGIN_ID}.refresh`,
	stop: `${PLUGIN_ID}.stop`
} as const;

export const TOOL_ID = 'open_git_graph';

export const MANUAL_ENTRY_LABEL = 'Enter repository path…';

export const STATUS_BAR_ID = 'gitlane.statusBar';

export type GitlaneConfig = {
	autoFollowThread: boolean;
	host: string;
	port: number;
	idleTimeoutMinutes: number;
	almaApiUrl: string;
	defaultRepo: string;
};

export type OpenResult = {
	ok: boolean;
	repo: string | null;
	branch: string | null;
	url: string | null;
	openedInSidebar: boolean;
	warning?: string;
	cancelled?: boolean;
};

export type RefreshResult = {
	ok: boolean;
	url: string | null;
	reloaded: boolean;
};

export type StopResult = {
	ok: boolean;
	stopped: string[];
};

/** Alma's runtime accepts `{ title, description, handler }` (see server.mjs). */
type CommandDefinition = {
	title: string;
	description?: string;
	handler: (...args: unknown[]) => Promise<unknown> | unknown;
};
type CommandsRegister = (id: string, definition: CommandDefinition) => Disposable;

type UIWithExternal = {
	openExternal?: (url: string) => Promise<boolean> | boolean;
};

export function readConfig(context: PluginContext): GitlaneConfig {
	const read = <T>(key: string, fallback: T): T => {
		try {
			const value = context.settings?.get<T>(key);
			if (value === undefined || value === null) return fallback;
			return value;
		} catch {
			return fallback;
		}
	};

	const rawPort = Number(read<number | string>('gitlane.port', 0));
	const port = Number.isFinite(rawPort) && rawPort >= 0 && rawPort <= 65535 ? Math.trunc(rawPort) : 0;
	const rawIdleTimeout = Number(read<number | string>('gitlane.idleTimeoutMinutes', 30));
	const idleTimeoutMinutes =
		Number.isFinite(rawIdleTimeout) && rawIdleTimeout >= 0 ? Math.trunc(rawIdleTimeout) : 30;
	return {
		autoFollowThread: read<boolean>('gitlane.autoFollowThread', true) !== false,
		host: String(read<string>('gitlane.host', '127.0.0.1') || '127.0.0.1'),
		port,
		idleTimeoutMinutes,
		almaApiUrl: String(read<string>('gitlane.almaApiUrl', 'http://127.0.0.1:23001') || 'http://127.0.0.1:23001'),
		defaultRepo: String(read<string>('gitlane.defaultRepo', '') || '')
	};
}

function basename(repo: string): string {
	return path.basename(repo) || repo;
}

/**
 * Alma plugin entry point (`manifest.main`).
 *
 * Embeds Gitlane's HTTP server in-process and points Alma's right-hand Artifact
 * Sidebar at it (`POST /api/iab/navigate`), so the commit graph renders inside
 * Alma with the status bar / command palette / AI tool driving it.
 */
export async function activate(context: PluginContext): Promise<PluginActivation> {
	const config = readConfig(context);
	const logger: PluginLogger | undefined = context.logger;
	const almaClient = new AlmaApiClient({ baseUrl: config.almaApiUrl, logger });
	const serverManager = new GitlaneServerManager({
		host: config.host,
		port: config.port,
		idleTimeoutMs: config.idleTimeoutMinutes * 60_000,
		logger
	});

	const disposables: Disposable[] = [];
	const track = <T extends Disposable>(disposable: T): T => {
		disposables.push(disposable);
		return disposable;
	};

	let activeThreadId: string | undefined;
	let lastOpened: { repo: string; url: string; threadId?: string; workspaceId?: string } | null = null;
	let disposed = false;

	const statusBar: StatusBarItem = track(
		context.ui.createStatusBarItem({ id: STATUS_BAR_ID, alignment: 'right', priority: 90 })
	);
	statusBar.command = COMMAND_IDS.open;
	statusBar.text = 'Git Graph';
	statusBar.tooltip = 'Gitlane — open the commit graph in the sidebar';
	statusBar.show();

	function notify(text: string, type: 'info' | 'success' | 'warning' | 'error' = 'info') {
		try {
			context.ui.showNotification(text, { type });
		} catch (err) {
			logger?.warn?.(`gitlane: cannot show notification: ${message(err)}`);
		}
	}

	function updateStatusBar(repo?: string | null, branch?: string | null) {
		if (!repo) {
			statusBar.text = 'Git Graph';
			statusBar.tooltip = 'Gitlane — open the commit graph in the sidebar';
			return;
		}
		const name = basename(repo);
		statusBar.text = branch ? `${name} (${branch})` : name;
		statusBar.tooltip = `Gitlane — ${repo}${branch ? ` on ${branch}` : ''}`;
	}

	async function toRepo(candidate?: string | null): Promise<string | null> {
		const value = candidate?.trim();
		if (!value) return null;
		try {
			return await resolveRepo(value);
		} catch {
			return null;
		}
	}

	async function workspaceForThread(threadId?: string): Promise<AlmaWorkspace | undefined> {
		try {
			return await almaClient.resolveWorkspaceForThread(threadId);
		} catch (err) {
			logger?.warn?.(`gitlane: cannot resolve workspace: ${message(err)}`);
			return undefined;
		}
	}

	async function currentThreadId(): Promise<string | undefined> {
		if (activeThreadId) return activeThreadId;
		try {
			const active = await context.chat?.getActiveThread?.();
			if (active?.id) {
				activeThreadId = active.id;
				return active.id;
			}
		} catch {
			/* ignore when chat:read is unavailable */
		}
		return undefined;
	}

	async function activeWorkspace(): Promise<AlmaWorkspace | undefined> {
		const threadId = await currentThreadId();
		return workspaceForThread(threadId);
	}

	async function allCandidateWorkspaces(): Promise<AlmaWorkspace[]> {
		const [herdr, alma] = await Promise.all([
			almaClient.listHerdrWorkspaces().catch(() => [] as AlmaWorkspace[]),
			almaClient.listWorkspaces().catch((err) => {
				logger?.warn?.(`gitlane: cannot list Alma workspaces: ${message(err)}`);
				return [] as AlmaWorkspace[];
			})
		]);
		return [...herdr, ...alma];
	}

	async function activeSidebarRepo(): Promise<{ repo: string; workspace?: AlmaWorkspace } | null> {
		const targets = await almaClient.listIabTargets();
		for (const target of targets) {
			if (!target.workspaceId) continue;
			const workspace = await almaClient.getWorkspace(target.workspaceId);
			const repo = await toRepo(workspace?.path);
			if (repo) return { repo, workspace };
		}
		return null;
	}

	async function workspaceForRepo(repo: string): Promise<AlmaWorkspace | undefined> {
		const current = await activeWorkspace();
		if (current && (await toRepo(current.path)) === repo) return current;
		const almaWorkspaces = await almaClient.listWorkspaces().catch(() => [] as AlmaWorkspace[]);
		for (const workspace of almaWorkspaces) {
			if ((await toRepo(workspace.path)) === repo) return workspace;
		}
		return current;
	}

	async function openExternal(url: string): Promise<boolean> {
		const ui = context.ui as unknown as UIWithExternal;
		if (typeof ui.openExternal !== 'function') return false;
		try {
			return Boolean(await ui.openExternal.call(context.ui, url));
		} catch (err) {
			logger?.warn?.(`gitlane: openExternal failed: ${message(err)}`);
			return false;
		}
	}

	async function pickRepoFromAlma(): Promise<string | null> {
		const items: QuickPickItem<string>[] = [];
		const seen = new Set<string>();
		const workspaces = await allCandidateWorkspaces();
		for (const workspace of workspaces) {
			const repo = await toRepo(workspace.path);
			if (!repo || seen.has(repo)) continue;
			seen.add(repo);
			items.push({
				label: workspace.name || basename(repo),
				description: repo,
				value: repo
			});
		}
		items.push({ label: MANUAL_ENTRY_LABEL, description: 'Type or paste a path', value: MANUAL_ENTRY_LABEL });

		let choice: string | undefined;
		try {
			choice = await context.ui.showQuickPick(items, {
				title: 'Git Graph: open repository',
				placeholder: 'Pick a git repository'
			});
		} catch (err) {
			logger?.warn?.(`gitlane: quick pick failed: ${message(err)}`);
			return null;
		}
		if (!choice) return null;
		if (choice !== MANUAL_ENTRY_LABEL) return toRepo(choice);

		let typed: string | undefined;
		try {
			typed = await context.ui.showInputBox({
				title: 'Git Graph: repository path',
				prompt: 'Path to a git repository',
				placeholder: config.defaultRepo || '~/code/my-project'
			});
		} catch (err) {
			logger?.warn?.(`gitlane: input box failed: ${message(err)}`);
			return null;
		}
		if (!typed?.trim()) return null;
		const repo = await toRepo(typed);
		if (!repo) notify(`Not a git repository: ${typed.trim()}`, 'error');
		return repo;
	}

	async function pickRepoTarget(explicit?: unknown): Promise<{ repo: string; workspaceId?: string } | null> {
		if (typeof explicit === 'string' && explicit.trim()) {
			const repo = await toRepo(explicit);
			if (repo) return { repo };
			notify(`Not a git repository: ${explicit.trim()}`, 'warning');
		}
		const currentWs = await activeWorkspace();
		const fromThread = await toRepo(currentWs?.path);
		if (fromThread) return { repo: fromThread, workspaceId: currentWs?.id };
		const fromSidebar = await activeSidebarRepo();
		if (fromSidebar) return { repo: fromSidebar.repo, workspaceId: fromSidebar.workspace?.id };
		const fromConfig = await toRepo(config.defaultRepo);
		if (fromConfig) return { repo: fromConfig };
		const picked = await pickRepoFromAlma();
		return picked ? { repo: picked } : null;
	}

	async function openResolvedRepo(
		repo: string,
		options: { announce?: boolean; workspaceId?: string } = {}
	): Promise<OpenResult> {
		const started = await serverManager.start(repo);
		const url = serverManager.embedUrl(repo) ?? started.embedUrl;
		const info = await getRepoInfo(repo).catch(() => null);
		const branch = info?.branch ?? null;
		const threadId = await currentThreadId();
		const workspaceId = options.workspaceId ?? (await workspaceForRepo(repo))?.id;

		let openedInSidebar = false;
		let warning: string | undefined;
		try {
			openedInSidebar = await almaClient.openInSidebar({ url, threadId, workspaceId });
		} catch (err) {
			warning = `Alma sidebar navigation failed: ${message(err)}`;
			if (options.announce !== false) {
				const external = await openExternal(url);
				notify(`${warning}${external ? ' — opened in the system browser' : ''}. ${url}`, 'warning');
			}
		}

		lastOpened = { repo, url, threadId, workspaceId };
		updateStatusBar(repo, branch);
		return {
			ok: true,
			repo,
			branch,
			url,
			openedInSidebar,
			...(warning ? { warning } : {})
		};
	}

	async function openRepository(
		repoArg?: unknown,
		options: { forcePick?: boolean; announce?: boolean } = {}
	): Promise<OpenResult> {
		const target: { repo: string; workspaceId?: string } | null = options.forcePick
			? await pickRepoFromAlma().then((repo) => (repo ? { repo } : null))
			: await pickRepoTarget(repoArg);
		if (!target) {
			return { ok: false, repo: null, branch: null, url: null, openedInSidebar: false, cancelled: true };
		}
		try {
			return await openResolvedRepo(target.repo, { ...options, workspaceId: target.workspaceId });
		} catch (err) {
			const text = `Git Graph could not open ${target.repo}: ${message(err)}`;
			if (options.announce !== false) notify(text, 'error');
			return { ok: false, repo: target.repo, branch: null, url: null, openedInSidebar: false, warning: text };
		}
	}

	async function refresh(): Promise<RefreshResult> {
		const workspace = await activeWorkspace();
		const repo = lastOpened?.repo ?? (await toRepo(workspace?.path));
		const previousUrl = lastOpened?.url ?? null;
		let url = lastOpened?.url ?? null;
		if (repo) {
			try {
				await serverManager.ensure(repo);
				url = serverManager.embedUrl(repo) ?? url;
				const info = await getRepoInfo(repo).catch(() => null);
				updateStatusBar(repo, info?.branch ?? null);
			} catch (err) {
				logger?.warn?.(`gitlane: cannot restart server for ${repo}: ${message(err)}`);
			}
		}

		let reloaded = false;
		if (url && url !== previousUrl) {
			try {
				reloaded = await almaClient.openInSidebar({
					url,
					threadId: activeThreadId,
					workspaceId: lastOpened?.workspaceId ?? workspace?.id
				});
			} catch (err) {
				logger?.warn?.(`gitlane: sidebar navigate failed: ${message(err)}`);
			}
		} else {
			try {
				reloaded = await almaClient.reloadSidebar(lastOpened?.workspaceId ?? workspace?.id);
			} catch (err) {
				logger?.warn?.(`gitlane: sidebar reload failed: ${message(err)}`);
			}
			if (!reloaded && url) {
				try {
					reloaded = await almaClient.openInSidebar({
						url,
						threadId: activeThreadId,
						workspaceId: lastOpened?.workspaceId ?? workspace?.id
					});
				} catch (err) {
					logger?.warn?.(`gitlane: sidebar re-open failed: ${message(err)}`);
				}
			}
		}
		if (repo && url) lastOpened = { repo, url, threadId: activeThreadId, workspaceId: lastOpened?.workspaceId };
		notify(reloaded ? 'Gitlane sidebar refreshed' : 'Gitlane is not open in the sidebar yet', reloaded ? 'info' : 'warning');
		return { ok: reloaded, url, reloaded };
	}

	async function stopServers(): Promise<StopResult> {
		const stopped = serverManager.repos;
		await serverManager.stopAll();
		lastOpened = null;
		updateStatusBar(null);
		notify(stopped.length ? `Gitlane local server stopped (${stopped.length})` : 'Gitlane local server was not running', 'info');
		return { ok: true, stopped };
	}

	async function onThreadActivated(threadId?: string): Promise<void> {
		if (!threadId) return;
		activeThreadId = threadId;
		const workspace = await workspaceForThread(threadId);
		const repo = await toRepo(workspace?.path);
		if (!repo) {
			updateStatusBar(null);
			return;
		}
		const info = await getRepoInfo(repo).catch(() => null);
		updateStatusBar(repo, info?.branch ?? null);

		// Auto-follow: only when the sidebar already shows a graph.
		if (!config.autoFollowThread || !lastOpened) return;
		if (lastOpened.repo === repo) {
			lastOpened = { ...lastOpened, threadId, workspaceId: workspace?.id };
			return;
		}
		try {
			await openResolvedRepo(repo, { announce: false });
		} catch (err) {
			logger?.warn?.(`gitlane: auto-follow failed for ${repo}: ${message(err)}`);
		}
	}

	const register = context.commands.register as unknown as CommandsRegister;
	const registerCommand = (
		shortId: keyof typeof COMMAND_IDS,
		title: string,
		description: string,
		handler: (...args: unknown[]) => Promise<unknown> | unknown
	) => {
		try {
			track(register(shortId, { title, description, handler }));
		} catch (err) {
			logger?.error?.(`gitlane: cannot register command ${shortId}: ${message(err)}`);
		}
	};

	registerCommand(
		'open',
		'Git Graph: Open in Sidebar',
		'Open the Gitlane commit graph for the active workspace in Alma\'s sidebar',
		async (repoArg?: unknown) => openRepository(repoArg)
	);
	registerCommand(
		'openRepo',
		'Git Graph: Open Repository in Sidebar…',
		'Pick a git repository and open its Gitlane commit graph in Alma\'s sidebar',
		async () => openRepository(undefined, { forcePick: true })
	);
	registerCommand('refresh', 'Git Graph: Refresh Sidebar View', 'Reload the Gitlane view in Alma\'s sidebar', async () =>
		refresh()
	);
	registerCommand('stop', 'Git Graph: Stop Local Server', 'Stop the embedded Gitlane HTTP server', async () =>
		stopServers()
	);

	try {
		track(
			context.tools.register(TOOL_ID, {
				description:
					'Open the Gitlane commit graph (lanes, commits, refs, diffs) for a git repository in Alma\'s sidebar.',
				parameters: z.object({
					repoPath: z
						.string()
						.optional()
						.describe('Path to a git repository. Defaults to the active thread workspace.')
				}),
				execute: async (params) => openRepository(params?.repoPath)
			})
		);
	} catch (err) {
		logger?.error?.(`gitlane: cannot register tool ${TOOL_ID}: ${message(err)}`);
	}

	const guard = <T>(fn: (input: T) => Promise<unknown>) => async (input: T): Promise<void> => {
		try {
			await fn(input);
		} catch (err) {
			logger?.warn?.(`gitlane: hook failed: ${message(err)}`);
		}
	};

	try {
		track(
			context.events.on(
				'thread.activated',
				guard<{ threadId?: string }>((input) => onThreadActivated(input?.threadId))
			)
		);
	} catch (err) {
		logger?.warn?.(`gitlane: cannot subscribe to thread.activated: ${message(err)}`);
	}

	try {
		track(context.events.on('app.willQuit', () => serverManager.stopAll().catch(() => {})));
	} catch (err) {
		logger?.warn?.(`gitlane: cannot subscribe to app.willQuit: ${message(err)}`);
	}

	logger?.info?.(`gitlane: activated (host ${serverManager.host}, port ${serverManager.port || 'auto'})`);

	return {
		async dispose(): Promise<void> {
			if (disposed) return;
			disposed = true;
			for (const disposable of disposables.splice(0).reverse()) {
				try {
					disposable.dispose?.();
				} catch (err) {
					logger?.warn?.(`gitlane: dispose failed: ${message(err)}`);
				}
			}
			try {
				statusBar.hide();
			} catch {
				/* already disposed */
			}
			await serverManager.dispose();
		}
	};
}
