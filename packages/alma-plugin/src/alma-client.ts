import type { PluginLogger } from './server-manager.js';

export const DEFAULT_ALMA_API_URL = 'http://127.0.0.1:23001';

export type FetchLike = (input: string | URL, init?: RequestInit) => Promise<Response>;

export type AlmaWorkspace = {
	id: string;
	path: string;
	name: string;
	[key: string]: unknown;
};

export type AlmaThread = {
	id: string;
	title?: string;
	workspaceId?: string;
	artifactWorkspaceId?: string;
	[key: string]: unknown;
};

export type AlmaApiClientOptions = {
	/** Alma's local REST API root. Defaults to http://127.0.0.1:23001. */
	baseUrl?: string;
	/** Injectable fetch, mostly for tests. Defaults to globalThis.fetch. */
	fetch?: FetchLike;
	/** Per-request timeout in ms (AbortSignal.timeout). */
	timeoutMs?: number;
	logger?: PluginLogger;
};

export type NavigateOptions = {
	url: string;
	threadId?: string;
	workspaceId?: string;
};

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null;
}

function asString(value: unknown): string | undefined {
	return typeof value === 'string' && value ? value : undefined;
}

function normalizeWorkspace(value: unknown): AlmaWorkspace | undefined {
	if (!isRecord(value)) return undefined;
	const path = asString(value.path);
	const id = asString(value.id) ?? path;
	if (!id || !path) return undefined;
	return {
		...value,
		id,
		path,
		name: asString(value.name) ?? path.split('/').filter(Boolean).pop() ?? path
	};
}

function normalizeThread(value: unknown): AlmaThread | undefined {
	if (!isRecord(value)) return undefined;
	const id = asString(value.id);
	if (!id) return undefined;
	return {
		...value,
		id,
		title: asString(value.title),
		workspaceId: asString(value.workspaceId),
		artifactWorkspaceId: asString(value.artifactWorkspaceId)
	};
}

function pickList<T>(value: unknown, key: string, map: (item: unknown) => T | undefined): T[] {
	const raw = Array.isArray(value) ? value : isRecord(value) && Array.isArray(value[key]) ? value[key] : [];
	return raw.map(map).filter((item): item is T => item !== undefined);
}

/**
 * Thin client for Alma's local REST API (the same API the desktop app serves on
 * 127.0.0.1:23001). Used to resolve the workspace of the active thread and to
 * drive the right-hand Artifact Sidebar (`/api/iab/navigate`, `/api/iab/reload`).
 */
export class AlmaApiClient {
	#baseUrl: string;
	#fetch: FetchLike;
	#timeoutMs: number;
	#logger: PluginLogger | undefined;

	constructor(options: AlmaApiClientOptions = {}) {
		this.#baseUrl = (options.baseUrl || DEFAULT_ALMA_API_URL).replace(/\/+$/, '');
		this.#fetch = options.fetch ?? (globalThis.fetch as FetchLike | undefined) ?? (() => Promise.reject(new Error('fetch is unavailable')));
		this.#timeoutMs = options.timeoutMs ?? 4000;
		this.#logger = options.logger;
	}

	get baseUrl() {
		return this.#baseUrl;
	}

	async #request<T>(path: string, init: RequestInit = {}): Promise<T> {
		const headers = new Headers(init.headers);
		headers.set('accept', 'application/json');
		if (init.body != null && !headers.has('content-type')) headers.set('content-type', 'application/json');
		const method = init.method || 'GET';
		const response = await this.#fetch(`${this.#baseUrl}${path}`, {
			...init,
			method,
			headers,
			signal: init.signal ?? AbortSignal.timeout(this.#timeoutMs)
		});
		const text = await response.text();
		if (!response.ok) {
			const detail = text ? `: ${text.slice(0, 200)}` : '';
			throw new Error(`Alma API ${method} ${path} failed (${response.status})${detail}`);
		}
		if (!text) return undefined as T;
		try {
			return JSON.parse(text) as T;
		} catch {
			throw new Error(`Alma API ${method} ${path} returned invalid JSON`);
		}
	}

	async listWorkspaces(): Promise<AlmaWorkspace[]> {
		return pickList(await this.#request<unknown>('/api/workspaces'), 'workspaces', normalizeWorkspace);
	}

	async listThreads(limit?: number): Promise<AlmaThread[]> {
		const threads = pickList(await this.#request<unknown>('/api/threads'), 'threads', normalizeThread);
		return typeof limit === 'number' && limit >= 0 ? threads.slice(0, limit) : threads;
	}

	async getThread(id: string): Promise<AlmaThread | undefined> {
		if (!id) return undefined;
		const data = await this.#request<unknown>(`/api/threads/${encodeURIComponent(id)}`);
		if (isRecord(data) && isRecord(data.thread)) return normalizeThread(data.thread);
		return normalizeThread(data);
	}

	/**
	 * Resolve the workspace Alma attaches to a thread. Alma keeps the artifact
	 * (right-hand) workspace in `artifactWorkspaceId` and the chat workspace in
	 * `workspaceId`; the artifact one wins because that is where the view lands.
	 */
	async resolveWorkspaceForThread(threadId?: string): Promise<AlmaWorkspace | undefined> {
		if (!threadId) return undefined;
		let thread: AlmaThread | undefined;
		try {
			thread = await this.getThread(threadId);
		} catch (err) {
			this.#logger?.warn(`gitlane: cannot read thread ${threadId}: ${message(err)}`);
			return undefined;
		}
		if (!thread) return undefined;
		const workspaceId = thread.artifactWorkspaceId || thread.workspaceId;
		if (!workspaceId) return undefined;
		try {
			const workspaces = await this.listWorkspaces();
			const match = workspaces.find((workspace) => workspace.id === workspaceId);
			if (match) return match;
		} catch (err) {
			this.#logger?.warn(`gitlane: cannot list Alma workspaces: ${message(err)}`);
		}
		// Fall back to a path carried on the thread itself, if Alma exposes one.
		const path = asString(thread.workspacePath) ?? asString(thread.cwd) ?? asString(thread.path);
		if (!path) return undefined;
		return { id: workspaceId, path, name: path.split('/').filter(Boolean).pop() ?? path };
	}

	/** Open (or re-point) Alma's right-hand Artifact Sidebar at `url`. */
	async openInSidebar({ url, threadId, workspaceId }: NavigateOptions): Promise<boolean> {
		const body: Record<string, string> = { url };
		if (threadId) body.thread = threadId;
		if (workspaceId) body.workspace = workspaceId;
		await this.#request<unknown>('/api/iab/navigate', { method: 'POST', body: JSON.stringify(body) });
		return true;
	}

	/** Reload the Artifact Sidebar (optionally scoped to one workspace). */
	async reloadSidebar(workspaceId?: string): Promise<boolean> {
		const body = workspaceId ? { workspace: workspaceId } : {};
		await this.#request<unknown>('/api/iab/reload', { method: 'POST', body: JSON.stringify(body) });
		return true;
	}
}

export function message(err: unknown): string {
	return err instanceof Error ? err.message : String(err);
}
