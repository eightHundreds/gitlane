import {
	execFile,
	spawn,
	type ChildProcess
} from 'node:child_process';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import type { Readable } from 'node:stream';
import { promisify } from 'node:util';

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
	/** Idle time before the backend exits. 0 disables it. Defaults to 30 minutes. */
	idleTimeoutMs?: number;
	logger?: PluginLogger;
	/** How long `stop()` waits for the process to exit before killing it. */
	closeTimeoutMs?: number;
};

export type GitlaneProcess = ChildProcess & { stdout: Readable; stderr: Readable };

/** One running Go backend (one process per resolved git root). */
export type GitlaneServer = {
	repo: string;
	host: string;
	port: number;
	url: string;
	csrfToken: string;
	process: GitlaneProcess;
};

export type StartedServer = {
	repo: string;
	url: string;
	embedUrl: string;
	port: number;
	csrfToken: string;
};

export type RepoInfo = {
	repo: string;
	head: string | null;
	branch: string | null;
	detached: boolean;
	uncommitted: number;
};

const require = createRequire(import.meta.url);
const execFileAsync = promisify(execFile);

/** Path to the Go backend shipped inside the `gitlane` package. */
export function gitlaneBinary(): string {
	let packageJson: string;
	try {
		packageJson = require.resolve('gitlane/package.json');
	} catch {
		throw new Error('The gitlane package is not installed');
	}
	const name = process.platform === 'win32' ? 'gitlane.exe' : 'gitlane';
	const local = path.join(path.dirname(packageJson), 'bin', name);
	if (existsSync(local)) return local;
	try {
		const gitlaneRequire = createRequire(packageJson);
		const platformPackage = gitlaneRequire.resolve(`gitlane-${process.platform}-${process.arch}/package.json`);
		const installed = path.join(path.dirname(platformPackage), name);
		if (existsSync(installed)) return installed;
	} catch {
		// Fall through to the original path so callers see a consistent error.
	}
	return local;
}

async function runBinary<T>(args: string[], parse: (stdout: string) => T): Promise<T> {
	const { stdout } = await execFileAsync(gitlaneBinary(), args, { encoding: 'utf8' });
	return parse(stdout);
}

/** Resolve a path to its git top-level (throws when it is not a repo). */
export function resolveRepo(repoPath: string): Promise<string> {
	return runBinary(['--resolve', repoPath], (stdout) => stdout.trim());
}

/** Read HEAD/branch/dirty state without starting a server. */
export function getRepoInfo(repoPath: string): Promise<RepoInfo> {
	return runBinary(['--info', repoPath], (stdout) => JSON.parse(stdout) as RepoInfo);
}

/** `?embed=alma` is the only parameter the sidebar UI needs. */
export function buildEmbedUrl(url: string): string {
	const parsed = new URL(url);
	parsed.search = '';
	parsed.searchParams.set('embed', 'alma');
	return parsed.toString();
}

function stopProcess(child: GitlaneProcess, timeoutMs: number): Promise<void> {
	if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
	return new Promise<void>((resolve) => {
		let settled = false;
		const finish = () => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			resolve();
		};
		const timer = setTimeout(() => {
			try {
				child.kill('SIGKILL');
			} catch {
				/* already gone */
			}
			finish();
		}, Math.max(0, timeoutMs));
		timer.unref?.();
		child.once('exit', finish);
		try {
			child.kill('SIGTERM');
		} catch {
			finish();
		}
	});
}

async function spawnServer(
	repo: string,
	host: string,
	port: number,
	idleTimeoutMs: number,
	logger?: PluginLogger
): Promise<GitlaneServer> {
	const args = ['--json', '--no-open', '--host', host, '--port', String(port)];
	if (idleTimeoutMs > 0) args.push('--idle-timeout', formatIdleTimeout(idleTimeoutMs));
	args.push(repo);
	const child = spawn(
		gitlaneBinary(),
		args,
		{ stdio: ['ignore', 'pipe', 'pipe'] }
	);
	child.stdout.setEncoding('utf8');
	child.stderr.setEncoding('utf8');
	let stdout = '';
	let stderr = '';
	child.stderr.on('data', (chunk: string) => {
		stderr = (stderr + chunk).slice(-4000);
	});
	return new Promise<GitlaneServer>((resolve, reject) => {
		let settled = false;
		const fail = (error: Error) => {
			if (settled) return;
			settled = true;
			child.removeAllListeners();
			try {
				child.kill('SIGKILL');
			} catch {
				/* already gone */
			}
			reject(error);
		};
		child.once('error', (error) => fail(error instanceof Error ? error : new Error(String(error))));
		child.once('exit', (code, signal) =>
			fail(
				new Error(
					`Gitlane server exited before listening (code ${code ?? 'null'}, signal ${signal ?? 'none'})${
						stderr ? `: ${stderr.trim()}` : ''
					}`
				)
			)
		);
		child.stdout.on('data', (chunk: string) => {
			stdout += chunk;
			const newline = stdout.indexOf('\n');
			if (newline < 0) return;
			const line = stdout.slice(0, newline).trim();
			if (!line) return;
			try {
				const info = JSON.parse(line) as {
					url: string;
					host: string;
					port: number;
					repo: string;
					csrfToken: string;
				};
				settled = true;
				child.removeAllListeners('exit');
				child.removeAllListeners('error');
				logger?.info?.(`gitlane: serving ${info.repo} on ${info.url}`);
				resolve({
					repo: info.repo,
					host: info.host,
					port: info.port,
					url: info.url,
					csrfToken: info.csrfToken,
					process: child
				});
			} catch (error) {
				fail(
					new Error(
						`Gitlane server sent invalid startup JSON: ${
							error instanceof Error ? error.message : String(error)
						}`
					)
				);
			}
		});
	});
}

function formatIdleTimeout(ms: number): string {
	if (ms % 60_000 === 0) return `${ms / 60_000}m`;
	if (ms % 1_000 === 0) return `${ms / 1_000}s`;
	return `${ms}ms`;
}

/**
 * Owns the embedded Gitlane HTTP servers — one per resolved git repository root.
 *
 * `gitlane` serves a single repo per listening server, so switching repos means
 * starting a second process. With a fixed `port` only one repo can be served at a
 * time, so the previous process is stopped before the new one binds.
 */
export class GitlaneServerManager {
	#host: string;
	#port: number;
	#idleTimeoutMs: number;
	#logger: PluginLogger | undefined;
	#closeTimeoutMs: number;
	#servers = new Map<string, GitlaneServer>();
	#pending = new Map<string, Promise<GitlaneServer>>();
	#closed = false;

	constructor(options: GitlaneServerManagerOptions = {}) {
		this.#host = options.host || '127.0.0.1';
		this.#port = Number.isFinite(options.port) ? Math.trunc(Number(options.port)) : 0;
		const idleTimeout = options.idleTimeoutMs ?? 30 * 60_000;
		this.#idleTimeoutMs =
			Number.isFinite(idleTimeout) && idleTimeout >= 0 ? Math.trunc(idleTimeout) : 30 * 60_000;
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

	/** `http://127.0.0.1:PORT/?embed=alma` for a repo that has a server. */
	embedUrl(repo: string): string | undefined {
		const listening = this.#servers.get(repo);
		return listening ? buildEmbedUrl(listening.url) : undefined;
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
			embedUrl: buildEmbedUrl(listening.url),
			port: listening.port,
			csrfToken: listening.csrfToken
		};
	}

	async #spawn(repo: string): Promise<GitlaneServer> {
		if (this.#port !== 0) {
			// A fixed port can only serve one repo: release it before rebinding.
			await this.#stopOthers(repo);
		}
		const listening = await spawnServer(repo, this.#host, this.#port, this.#idleTimeoutMs, this.#logger);
		if (this.#closed) {
			await stopProcess(listening.process, 0);
			throw new Error('GitlaneServerManager has been disposed');
		}
		this.#servers.set(repo, listening);
		listening.process.once('exit', () => {
			if (this.#servers.get(repo) !== listening) return;
			this.#servers.delete(repo);
			this.#logger?.info?.(`gitlane: server for ${repo} exited`);
		});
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
		this.#logger?.info?.(`gitlane: stopping server for ${repo}`);
		await stopProcess(listening.process, this.#closeTimeoutMs);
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
