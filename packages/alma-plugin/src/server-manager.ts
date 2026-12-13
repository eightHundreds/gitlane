import type { Server } from 'node:http';
import { listenGitGraph, resolveRepo } from 'gitlane';

export type ThemeName = 'dark' | 'light';
export type ThemeSource = ThemeName | (() => ThemeName | undefined) | undefined;

export type PluginLogger = {
	info(message: string, ...args: unknown[]): void;
	warn(message: string, ...args: unknown[]): void;
	error(message: string, ...args: unknown[]): void;
	debug?(message: string, ...args: unknown[]): void;
};

export type GitlaneServerManagerOptions = {
	/** Interface to bind. Defaults to 127.0.0.1. */
	host?: string;
	/** Port to bind; 0 (the default) lets the OS pick a free port. */
	port?: number;
	/** Theme forwarded to the UI as `?theme=`. */
	theme?: ThemeSource;
	logger?: PluginLogger;
	/** How long `stop()` waits for sockets to drain before giving up. */
	closeTimeoutMs?: number;
};

/** The object returned by `listenGitGraph()` in the `gitlane` package. */
export type GitlaneServer = Awaited<ReturnType<typeof listenGitGraph>>;

export type StartedServer = {
	repo: string;
	url: string;
	embedUrl: string;
	port: number;
	server: Server;
	csrfToken: string;
};

/** `?embed=alma` (plus an optional `&theme=dark|light`) is what the UI reacts to. */
export function buildEmbedUrl(url: string, theme?: ThemeName): string {
	const parsed = new URL(url);
	parsed.searchParams.set('embed', 'alma');
	if (theme === 'dark' || theme === 'light') parsed.searchParams.set('theme', theme);
	return parsed.toString();
}

function closeServer(server: Server, timeoutMs: number): Promise<void> {
	return new Promise<void>((resolve) => {
		let settled = false;
		const finish = () => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			resolve();
		};
		const timer = setTimeout(() => {
			// Last resort: never let Alma's ~3s deactivation timeout fire.
			try {
				server.closeAllConnections?.();
			} catch {
				/* already closed */
			}
			finish();
		}, Math.max(0, timeoutMs));
		timer.unref?.();

		// Keep-alive sockets (undici, Chromium) would otherwise hold close() open.
		try {
			server.closeIdleConnections?.();
			server.closeAllConnections?.();
		} catch {
			/* not listening */
		}
		try {
			server.close(() => finish());
		} catch {
			finish();
		}
	});
}

/**
 * Owns the embedded Gitlane HTTP servers — one per resolved git repository root.
 *
 * `gitlane` serves a single repo per listening server, so switching repos means
 * starting a second server. With a fixed `port` only one repo can be served at a
 * time, so the previous server is stopped before the new one binds.
 */
export class GitlaneServerManager {
	#host: string;
	#port: number;
	#theme: ThemeSource;
	#logger: PluginLogger | undefined;
	#closeTimeoutMs: number;
	#servers = new Map<string, GitlaneServer>();
	#pending = new Map<string, Promise<GitlaneServer>>();
	#closed = false;

	constructor(options: GitlaneServerManagerOptions = {}) {
		this.#host = options.host || '127.0.0.1';
		this.#port = Number.isFinite(options.port) ? Math.trunc(Number(options.port)) : 0;
		this.#theme = options.theme;
		this.#logger = options.logger;
		this.#closeTimeoutMs = options.closeTimeoutMs ?? 1500;
	}

	get host() {
		return this.#host;
	}

	get port() {
		return this.#port;
	}

	/** Resolved repository roots that currently have a server. */
	get repos(): string[] {
		return [...this.#servers.keys()];
	}

	get size() {
		return this.#servers.size;
	}

	get closed() {
		return this.#closed;
	}

	has(repo: string) {
		return this.#servers.has(repo);
	}

	url(repo: string): string | undefined {
		return this.#servers.get(repo)?.url;
	}

	theme(): ThemeName | undefined {
		const theme = this.#theme;
		const value = typeof theme === 'function' ? theme() : theme;
		return value === 'dark' || value === 'light' ? value : undefined;
	}

	/** `http://127.0.0.1:PORT/?embed=alma[&theme=…]` for a repo that has a server. */
	embedUrl(repo: string, theme: ThemeName | undefined = this.theme()): string | undefined {
		const listening = this.#servers.get(repo);
		return listening ? buildEmbedUrl(listening.url, theme) : undefined;
	}

	/** Resolve a path to its git top-level (throws when it is not a repo). */
	resolve(repoPath: string): Promise<string> {
		return resolveRepo(repoPath);
	}

	/**
	 * Start (or reuse) the server for a repository. Concurrent calls for the same
	 * repo share one in-flight start.
	 */
	async ensure(repoPath: string): Promise<GitlaneServer> {
		if (this.#closed) throw new Error('GitlaneServerManager has been disposed');
		const repo = await resolveRepo(repoPath);
		const existing = this.#servers.get(repo);
		if (existing) return existing;
		const inflight = this.#pending.get(repo);
		if (inflight) return inflight;
		const starting = this.#spawn(repo).finally(() => this.#pending.delete(repo));
		this.#pending.set(repo, starting);
		return starting;
	}

	/** Start (or reuse) a server and describe how to reach it. */
	async start(repoPath: string): Promise<StartedServer> {
		const listening = await this.ensure(repoPath);
		return {
			repo: listening.repo,
			url: listening.url,
			embedUrl: buildEmbedUrl(listening.url, this.theme()),
			port: listening.port,
			server: listening.server,
			csrfToken: listening.csrfToken
		};
	}

	async #spawn(repo: string): Promise<GitlaneServer> {
		if (this.#port !== 0) {
			// A fixed port can only serve one repo: release it before rebinding.
			await this.#stopOthers(repo);
		}
		const listening = await listenGitGraph({ repo, host: this.#host, port: this.#port });
		if (this.#closed) {
			await closeServer(listening.server, 0);
			throw new Error('GitlaneServerManager has been disposed');
		}
		this.#servers.set(repo, listening);
		this.#logger?.info(`gitlane: serving ${repo} on ${listening.url}`);
		return listening;
	}

	async #stopOthers(keep: string): Promise<void> {
		const others = [...this.#servers.keys()].filter((repo) => repo !== keep);
		await Promise.all(others.map((repo) => this.#stopRepo(repo)));
	}

	async #stopRepo(repo: string): Promise<void> {
		const listening = this.#servers.get(repo);
		if (!listening) return;
		this.#servers.delete(repo);
		this.#logger?.info(`gitlane: stopping server for ${repo}`);
		await closeServer(listening.server, this.#closeTimeoutMs);
	}

	/** Stop one repo's server (or every server when `repo` is omitted). */
	async stop(repo?: string): Promise<void> {
		if (repo == null) return this.stopAll();
		let key = repo;
		try {
			const resolved = await resolveRepo(repo);
			if (this.#servers.has(resolved)) key = resolved;
		} catch {
			/* fall back to the raw string */
		}
		if (this.#servers.has(key)) {
			await this.#stopRepo(key);
			return;
		}
		const inflight = this.#pending.get(key);
		if (inflight) {
			await inflight.catch(() => {});
			await this.#stopRepo(key);
		}
	}

	/** Stop every server. Safe to call repeatedly. */
	async stopAll(): Promise<void> {
		const repos = [...this.#servers.keys()];
		await Promise.all(repos.map((repo) => this.#stopRepo(repo)));
		await Promise.all([...this.#pending.values()].map((p) => p.catch(() => {})));
	}

	/** Stop every server and refuse to start new ones. */
	async dispose(): Promise<void> {
		this.#closed = true;
		await this.stopAll();
	}
}
