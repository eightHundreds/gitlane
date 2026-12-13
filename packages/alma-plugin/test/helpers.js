import http from 'node:http';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const execFileAsync = promisify(execFile);

export async function git(repo, args) {
	const { stdout } = await execFileAsync('git', args, {
		cwd: repo,
		encoding: 'utf8',
		env: { ...process.env, GIT_TERMINAL_PROMPT: '0' }
	});
	return stdout.replace(/\n$/, '');
}

/**
 * Real temporary git repo. `mkdtemp` returns a symlinked path on macOS
 * (/var → /private/var), so resolve it first — `git rev-parse --show-toplevel`
 * reports the real path and assertions compare against it.
 */
export async function createRepo(name = 'repo', branch = 'main') {
	const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), `gitlane-alma-${name}-`)));
	await git(dir, ['init']);
	await git(dir, ['symbolic-ref', 'HEAD', `refs/heads/${branch}`]);
	await git(dir, ['config', 'user.name', 'Alma Test']);
	await git(dir, ['config', 'user.email', 'alma@example.com']);
	await git(dir, ['config', 'commit.gpgsign', 'false']);
	await git(dir, ['config', 'tag.gpgsign', 'false']);
	await fs.writeFile(path.join(dir, 'README.md'), `# ${name}\n`);
	await git(dir, ['add', 'README.md']);
	await git(dir, ['commit', '-m', `initial commit for ${name}`]);
	return dir;
}

export async function removeRepo(repo) {
	if (repo) await fs.rm(repo, { recursive: true, force: true });
}

/** Minimal stand-in for Alma's local REST API (127.0.0.1:23001 in the app). */
export async function createMockAlma() {
	const state = {
		workspaces: [],
		herdrWorkspaces: [],
		iabTargets: [],
		threads: new Map(),
		navigate: [],
		reload: [],
		requests: [],
		failNavigate: false,
		failReload: false
	};

	const server = http.createServer(async (req, res) => {
		const url = new URL(req.url || '/', 'http://127.0.0.1');
		state.requests.push(`${req.method} ${url.pathname}`);
		const send = (status, body) => {
			const payload = body === undefined ? '' : JSON.stringify(body);
			res.writeHead(status, {
				'content-type': 'application/json; charset=utf-8',
				'content-length': Buffer.byteLength(payload)
			});
			res.end(payload);
		};
		const readBody = async () => {
			const chunks = [];
			for await (const chunk of req) chunks.push(chunk);
			const raw = Buffer.concat(chunks).toString('utf8');
			return raw ? JSON.parse(raw) : {};
		};

		try {
			if (req.method === 'GET' && url.pathname === '/api/workspaces') {
				const includeHidden = url.searchParams.get('includeHiddenTemporary') === 'true';
				const list = includeHidden
					? state.workspaces
					: state.workspaces.filter((ws) => ws.showInList !== false);
				return send(200, list);
			}
			const wsMatch = url.pathname.match(/^\/api\/workspaces\/([^/]+)$/);
			if (req.method === 'GET' && wsMatch) {
				const id = decodeURIComponent(wsMatch[1]);
				const ws = state.workspaces.find((w) => w.id === id);
				return ws ? send(200, ws) : send(404, { error: 'workspace not found' });
			}
			if (req.method === 'GET' && url.pathname === '/api/herdr/workspaces') {
				return send(200, { workspaces: state.herdrWorkspaces });
			}
			if (req.method === 'GET' && url.pathname === '/api/iab/status') {
				return send(200, { targets: state.iabTargets });
			}
			if (req.method === 'GET' && url.pathname === '/api/threads') return send(200, [...state.threads.values()]);

			const threadMatch = url.pathname.match(/^\/api\/threads\/([^/]+)$/);
			if (req.method === 'GET' && threadMatch) {
				const thread = state.threads.get(decodeURIComponent(threadMatch[1]));
				return thread ? send(200, thread) : send(404, { error: 'thread not found' });
			}

			if (req.method === 'POST' && url.pathname === '/api/iab/navigate') {
				const body = await readBody();
				if (state.failNavigate) return send(500, { error: 'sidebar unavailable' });
				state.navigate.push(body);
				return send(200, { ok: true });
			}

			if (req.method === 'POST' && url.pathname === '/api/iab/reload') {
				const body = await readBody();
				if (state.failReload) return send(500, { error: 'reload failed' });
				state.reload.push(body);
				return send(200, { ok: true });
			}

			send(404, { error: `no route ${req.method} ${url.pathname}` });
		} catch (err) {
			send(500, { error: err.message });
		}
	});

	await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
	const address = server.address();

	return {
		url: `http://127.0.0.1:${address.port}`,
		state,
		addWorkspace(workspace) {
			state.workspaces.push(workspace);
			return workspace;
		},
		addThread(thread) {
			state.threads.set(thread.id, thread);
			return thread;
		},
		async close() {
			await new Promise((resolve) => {
				server.closeAllConnections?.();
				server.close(resolve);
			});
		}
	};
}

function memoryStorage() {
	const map = new Map();
	return {
		async get(key, fallback) {
			return map.has(key) ? map.get(key) : fallback;
		},
		async set(key, value) {
			map.set(key, value);
		},
		async delete(key) {
			map.delete(key);
		},
		async keys() {
			return [...map.keys()];
		},
		async clear() {
			map.clear();
		}
	};
}

/**
 * Mock `PluginContext` shaped like alma-plugin-api@0.1.2 / Alma 0.4.x, with
 * every call recorded so tests can assert on what the plugin did.
 */
export function createMockContext(options = {}) {
	const settings = { ...(options.settings || {}) };
	const notifications = [];
	const errors = [];
	const warnings = [];
	const quickPickCalls = [];
	const inputBoxCalls = [];
	const quickPickQueue = [];
	const inputBoxQueue = [];
	const externalOpens = [];
	const statusBars = [];
	const commands = new Map();
	const tools = new Map();
	const hooks = new Map();
	const logs = [];

	const disposable = (onDispose) => {
		const handle = {
			disposed: false,
			dispose() {
				if (handle.disposed) return;
				handle.disposed = true;
				onDispose?.();
			}
		};
		return handle;
	};

	const ui = {
		showNotification(message, notificationOptions = {}) {
			notifications.push({ message, ...notificationOptions });
		},
		showError(message) {
			errors.push(message);
		},
		showWarning(message) {
			warnings.push(message);
		},
		async showQuickPick(items, quickPickOptions) {
			quickPickCalls.push({ items, options: quickPickOptions });
			const next = quickPickQueue.shift();
			return typeof next === 'function' ? next(items, quickPickOptions) : next;
		},
		async showInputBox(inputOptions) {
			inputBoxCalls.push(inputOptions);
			const next = inputBoxQueue.shift();
			return typeof next === 'function' ? next(inputOptions) : next;
		},
		async showConfirmDialog() {
			return true;
		},
		async withProgress(_options, task) {
			return task({ report() {} }, { isCancellationRequested: false });
		},
		createStatusBarItem(itemOptions) {
			const item = {
				...itemOptions,
				text: '',
				tooltip: undefined,
				command: undefined,
				visible: false,
				disposed: false,
				show() {
					item.visible = true;
				},
				hide() {
					item.visible = false;
				},
				dispose() {
					item.disposed = true;
					item.visible = false;
				}
			};
			statusBars.push(item);
			return item;
		},
		theme: {
			current: { id: options.themeId || 'dark-default', name: 'Dark', type: options.theme || 'dark' },
			onChange: () => disposable()
		},
		async openExternal(url) {
			externalOpens.push(url);
			return true;
		}
	};

	const context = {
		id: 'gitlane-sidebar',
		extensionPath: options.extensionPath || process.cwd(),
		storagePath: options.storagePath || os.tmpdir(),
		globalStoragePath: options.storagePath || os.tmpdir(),
		logger: {
			info: (message, ...args) => logs.push(['info', message, ...args]),
			warn: (message, ...args) => logs.push(['warn', message, ...args]),
			error: (message, ...args) => logs.push(['error', message, ...args]),
			debug: (message, ...args) => logs.push(['debug', message, ...args])
		},
		storage: { local: memoryStorage(), workspace: memoryStorage(), secrets: memoryStorage() },
		tools: {
			register(id, definition) {
				tools.set(id, definition);
				return disposable(() => tools.delete(id));
			},
			unregister(id) {
				tools.delete(id);
			}
		},
		commands: {
			register(id, definition) {
				commands.set(id, definition);
				return disposable(() => commands.delete(id));
			},
			async execute(id, ...args) {
				const definition = commands.get(id);
				if (!definition) throw new Error(`unknown command: ${id}`);
				const handler = typeof definition === 'function' ? definition : definition.handler;
				return handler(...args);
			}
		},
		events: {
			on(name, handler) {
				const list = hooks.get(name) || [];
				list.push(handler);
				hooks.set(name, list);
				return disposable(() => {
					const current = hooks.get(name) || [];
					const index = current.indexOf(handler);
					if (index >= 0) current.splice(index, 1);
				});
			},
			once(name, handler) {
				return context.events.on(name, handler);
			}
		},
		ui,
		chat: {
			async listThreads() {
				return [...almaThreads()];
			},
			async getThread(id) {
				return almaThreads().find((thread) => thread.id === id);
			},
			async getActiveThread() {
				return undefined;
			},
			async createThread() {
				throw new Error('not implemented in the mock');
			},
			async getMessages() {
				return [];
			}
		},
		providers: {
			async list() {
				return [];
			},
			async get() {
				return undefined;
			},
			register() {
				return disposable();
			}
		},
		workspace: {
			rootPath: options.workspaceRoot,
			workspaceFolders: [],
			async readFile() {
				return new Uint8Array();
			},
			async writeFile() {},
			async stat() {
				return { type: 'file', size: 0, mtime: 0, ctime: 0 };
			},
			async readDirectory() {
				return [];
			},
			createFileSystemWatcher() {
				return {
					onDidCreate: () => disposable(),
					onDidChange: () => disposable(),
					onDidDelete: () => disposable(),
					dispose() {}
				};
			}
		},
		settings: {
			get(key, fallback) {
				return key in settings ? settings[key] : fallback;
			},
			async update(key, value) {
				settings[key] = value;
			},
			onDidChange: () => disposable()
		},
		i18n: { t: (key) => key, locale: 'en', onDidChangeLocale: () => disposable() }
	};

	function almaThreads() {
		return [];
	}

	return {
		context,
		settings,
		notifications,
		errors,
		warnings,
		quickPickCalls,
		inputBoxCalls,
		quickPickQueue,
		inputBoxQueue,
		externalOpens,
		statusBars,
		commands,
		tools,
		hooks,
		logs,
		statusBar: () => statusBars[0],
		async emit(name, input) {
			const list = [...(hooks.get(name) || [])];
			const results = [];
			for (const handler of list) results.push(await handler(input));
			return results;
		}
	};
}
