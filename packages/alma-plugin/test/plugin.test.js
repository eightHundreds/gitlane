import { describe, it, before, after, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { activate, readConfig, COMMAND_IDS, TOOL_ID } from '../dist/main.js';
import { createMockAlma, createMockContext, createRepo, removeRepo } from './helpers.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const manifest = JSON.parse(await fs.readFile(path.join(root, 'manifest.json'), 'utf8'));

const repoName = (repo) => path.basename(repo);

describe('activate() against a live mock Alma API', () => {
	let repoA;
	let repoB;
	let alma;
	let mock;
	let plugin;

	before(async () => {
		repoA = await createRepo('one');
		repoB = await createRepo('two');
	});

	after(async () => {
		await removeRepo(repoA);
		await removeRepo(repoB);
	});

	beforeEach(async () => {
		alma = await createMockAlma();
		alma.addWorkspace({ id: 'ws-a', name: 'one', path: repoA });
		alma.addWorkspace({ id: 'ws-b', name: 'two', path: repoB });
		alma.addThread({ id: 'thread-a', title: 'Repo A', workspaceId: 'ws-a', artifactWorkspaceId: 'ws-a' });
		alma.addThread({ id: 'thread-b', title: 'Repo B', workspaceId: 'ws-b', artifactWorkspaceId: 'ws-b' });
		mock = createMockContext({
			settings: {
				'gitlane.almaApiUrl': alma.url,
				'gitlane.autoFollowThread': true
			}
		});
		plugin = await activate(mock.context);
	});

	afterEach(async () => {
		await plugin.dispose();
		await alma.close();
	});

	it('creates the status bar item, commands, tool, and lifecycle hooks', () => {
		const bar = mock.statusBar();
		assert.equal(bar.id, 'gitlane.statusBar');
		assert.equal(bar.alignment, 'right');
		assert.equal(bar.priority, 90);
		assert.equal(bar.command, 'gitlane-sidebar.open');
		assert.equal(bar.text, 'Git Graph');
		assert.equal(bar.visible, true);
		assert.match(bar.tooltip, /Gitlane/);

		// Short ids: Alma prefixes them with the plugin id itself.
		assert.deepEqual([...mock.commands.keys()].sort(), ['open', 'openRepo', 'refresh', 'stop']);
		const declared = manifest.contributes.commands.map((command) => command.id);
		for (const [shortId, definition] of mock.commands) {
			assert.ok(declared.includes(`gitlane-sidebar.${shortId}`), `${shortId} must be declared in manifest.json`);
			assert.equal(typeof definition.handler, 'function');
			assert.ok(definition.title.startsWith('Git Graph: '), `${shortId} needs a title`);
			assert.ok(definition.description.length > 10, `${shortId} needs a description`);
		}
		assert.deepEqual(
			Object.fromEntries([...mock.commands].map(([id, def]) => [id, def.title])),
			{
				open: 'Git Graph: Open in Sidebar',
				openRepo: 'Git Graph: Open Repository in Sidebar…',
				refresh: 'Git Graph: Refresh Sidebar View',
				stop: 'Git Graph: Stop Local Server'
			}
		);

		const tool = mock.tools.get(TOOL_ID);
		assert.ok(tool, 'open_git_graph must be registered');
		assert.equal(tool.parameters.safeParse({}).success, true);
		assert.equal(tool.parameters.safeParse({ repoPath: repoA }).success, true);
		assert.equal(tool.parameters.safeParse({ repoPath: 42 }).success, false);
		assert.match(tool.description, /Gitlane/);

		assert.ok(mock.hooks.has('thread.activated'));
		assert.ok(mock.hooks.has('app.willQuit'));
	});

	it('shows the active thread repository and branch in the status bar', async () => {
		await mock.emit('thread.activated', { threadId: 'thread-a' });
		assert.equal(mock.statusBar().text, `${repoName(repoA)} (main)`);
		assert.ok(mock.statusBar().tooltip.includes(repoA));

		await mock.emit('thread.activated', { threadId: 'thread-b' });
		assert.equal(mock.statusBar().text, `${repoName(repoB)} (main)`);

		// Unknown thread / non-repo workspace falls back to the generic label.
		await mock.emit('thread.activated', { threadId: 'does-not-exist' });
		assert.equal(mock.statusBar().text, 'Git Graph');
	});

	it('opens the active thread repository in Alma\'s sidebar with an embed URL', async () => {
		await mock.emit('thread.activated', { threadId: 'thread-a' });
		const result = await mock.context.commands.execute('open');

		assert.equal(result.ok, true);
		assert.equal(result.repo, repoA);
		assert.equal(result.branch, 'main');
		assert.equal(result.openedInSidebar, true);
		assert.equal(result.warning, undefined);
		assert.match(result.url, /^http:\/\/127\.0\.0\.1:\d+\/\?embed=alma$/);

		assert.equal(alma.state.navigate.length, 1);
		const call = alma.state.navigate[0];
		assert.equal(call.url, result.url);
		assert.equal(call.thread, 'thread-a');
		assert.equal(call.workspace, 'ws-a');

		// The embedded Gitlane server really serves the graph UI.
		const page = await (await fetch(result.url)).text();
		assert.match(page, /csrf-token/);
		const health = await (await fetch(new URL('/api/health', result.url))).json();
		assert.equal(health.repo, repoA);
		assert.equal(health.branch, 'main');
	});

	it('auto-follows a newly activated thread into another repository', async () => {
		await mock.emit('thread.activated', { threadId: 'thread-a' });
		await mock.context.commands.execute('open');
		assert.equal(alma.state.navigate.length, 1);

		await mock.emit('thread.activated', { threadId: 'thread-b' });
		assert.equal(alma.state.navigate.length, 2, 'auto-follow must re-point the sidebar');
		const second = alma.state.navigate[1];
		assert.equal(second.thread, 'thread-b');
		assert.equal(second.workspace, 'ws-b');
		assert.equal((await (await fetch(new URL('/api/health', second.url))).json()).repo, repoB);
		assert.equal(mock.statusBar().text, `${repoName(repoB)} (main)`);

		// Re-activating the same thread must not navigate again.
		await mock.emit('thread.activated', { threadId: 'thread-b' });
		assert.equal(alma.state.navigate.length, 2);

		// The first repo's server is still alive (port 0 → one server per repo).
		const first = alma.state.navigate[0];
		assert.equal((await (await fetch(new URL('/api/health', first.url))).json()).repo, repoA);
	});

	it('does not auto-follow when gitlane.autoFollowThread is false', async () => {
		const quiet = createMockContext({
			settings: { 'gitlane.almaApiUrl': alma.url, 'gitlane.autoFollowThread': false }
		});
		const quietPlugin = await activate(quiet.context);
		try {
			await quiet.emit('thread.activated', { threadId: 'thread-a' });
			await quiet.context.commands.execute('open');
			assert.equal(alma.state.navigate.length, 1);

			await quiet.emit('thread.activated', { threadId: 'thread-b' });
			assert.equal(alma.state.navigate.length, 1, 'auto-follow is disabled');
			assert.equal(quiet.statusBar().text, `${repoName(repoB)} (main)`);
		} finally {
			await quietPlugin.dispose();
		}
	});

	it('opens a repository picked from the QuickPick list', async () => {
		mock.quickPickQueue.push((items) => {
			assert.ok(items.some((item) => item.value === repoA), 'git workspaces are listed');
			assert.ok(items.some((item) => item.value === repoB));
			assert.ok(items.some((item) => /Enter repository path/.test(item.label)), 'manual entry is offered');
			return repoB;
		});
		const result = await mock.context.commands.execute('openRepo');
		assert.equal(result.ok, true);
		assert.equal(result.repo, repoB);
		assert.equal(mock.quickPickCalls.length, 1);
		assert.equal(mock.inputBoxCalls.length, 0);
		assert.equal(alma.state.navigate.length, 1);
		assert.equal(new URL(alma.state.navigate[0].url).searchParams.get('embed'), 'alma');
	});

	it('opens a typed path from the manual QuickPick entry', async () => {
		mock.quickPickQueue.push((items) => items.find((item) => /Enter repository path/.test(item.label)).value);
		mock.inputBoxQueue.push(repoB);
		const result = await mock.context.commands.execute('openRepo');
		assert.equal(result.ok, true);
		assert.equal(result.repo, repoB);
		assert.equal(mock.inputBoxCalls.length, 1);
		assert.match(mock.inputBoxCalls[0].title, /repository path/i);
		assert.equal(alma.state.navigate.length, 1);
	});

	it('reports a cancelled QuickPick instead of opening anything', async () => {
		mock.quickPickQueue.push(() => undefined);
		const result = await mock.context.commands.execute('openRepo');
		assert.equal(result.ok, false);
		assert.equal(result.cancelled, true);
		assert.equal(alma.state.navigate.length, 0);
	});

	it('invokes the open_git_graph AI tool with and without repoPath', async () => {
		const tool = mock.tools.get(TOOL_ID);
		await mock.emit('thread.activated', { threadId: 'thread-a' });
		const explicit = await tool.execute(
			tool.parameters.parse({ repoPath: repoB }),
			{ threadId: 'thread-a', messageId: 'msg-1' }
		);
		assert.deepEqual(Object.keys(explicit).sort(), ['branch', 'ok', 'openedInSidebar', 'repo', 'url']);
		assert.equal(explicit.ok, true);
		assert.equal(explicit.repo, repoB);
		assert.equal(explicit.branch, 'main');
		assert.equal(explicit.openedInSidebar, true);
		assert.match(explicit.url, /embed=alma/);

		// No argument: falls back to the active thread workspace.
		const implicit = await tool.execute(tool.parameters.parse({}), { threadId: 'thread-a', messageId: 'msg-2' });
		assert.equal(implicit.repo, repoA);
		assert.equal(alma.state.navigate.length, 2);
	});

	it('falls back to openExternal and a warning when sidebar navigation fails', async () => {
		await mock.emit('thread.activated', { threadId: 'thread-a' });
		alma.state.failNavigate = true;

		const result = await mock.context.commands.execute('open');
		assert.equal(result.ok, true);
		assert.equal(result.openedInSidebar, false);
		assert.match(result.warning, /Alma sidebar navigation failed/);
		assert.deepEqual(mock.externalOpens, [result.url]);
		assert.ok(
			mock.notifications.some((n) => n.type === 'warning' && n.message.includes(result.url)),
			'the URL must be shown so the user can open it manually'
		);
		// The graph is still reachable even though Alma refused the sidebar.
		assert.equal((await (await fetch(new URL('/api/health', result.url))).json()).repo, repoA);
	});

	it('refreshes and stops the sidebar view', async () => {
		await mock.emit('thread.activated', { threadId: 'thread-a' });
		const opened = await mock.context.commands.execute('open');

		const refreshed = await mock.context.commands.execute('refresh');
		assert.equal(refreshed.ok, true);
		assert.equal(refreshed.reloaded, true);
		assert.equal(alma.state.reload.length, 1);
		assert.equal(alma.state.reload[0].workspace, 'ws-a');

		const stopped = await mock.context.commands.execute('stop');
		assert.equal(stopped.ok, true);
		assert.deepEqual(stopped.stopped, [repoA]);
		assert.equal(mock.statusBar().text, 'Git Graph');
		await assert.rejects(fetch(opened.url), 'stop must close the embedded server');

		// Refresh after a stop restarts the server for the active thread.
		const again = await mock.context.commands.execute('refresh');
		assert.equal(again.ok, true);
		assert.match(again.url, /embed=alma/);
		assert.equal(alma.state.reload.length, 1, 'a restarted server is navigated, not reloaded at a dead URL');
		assert.equal(alma.state.navigate.length, 2);
		assert.equal(alma.state.navigate[1].url, again.url);
		assert.equal((await (await fetch(new URL('/api/health', again.url))).json()).repo, repoA);
	});

	it('re-opens the sidebar when /api/iab/reload is unavailable', async () => {
		await mock.emit('thread.activated', { threadId: 'thread-a' });
		const opened = await mock.context.commands.execute('open');
		alma.state.failReload = true;

		const refreshed = await mock.context.commands.execute('refresh');
		assert.equal(refreshed.ok, true);
		assert.equal(alma.state.reload.length, 0);
		assert.equal(alma.state.navigate.length, 2, 'refresh falls back to /api/iab/navigate');
		assert.equal(alma.state.navigate[1].url, opened.url);
	});

	it('stops every server on app.willQuit', async () => {
		await mock.emit('thread.activated', { threadId: 'thread-a' });
		const opened = await mock.context.commands.execute('open');
		await mock.emit('app.willQuit', {});
		await assert.rejects(fetch(opened.url));
	});

	it('dispose() tears down disposables and every embedded server', async () => {
		await mock.emit('thread.activated', { threadId: 'thread-a' });
		const opened = await mock.context.commands.execute('open');
		assert.equal(mock.commands.size, 4);
		assert.equal(mock.tools.size, 1);

		await plugin.dispose();

		assert.equal(mock.commands.size, 0, 'command disposables must be disposed');
		assert.equal(mock.tools.size, 0, 'tool disposable must be disposed');
		assert.equal(mock.hooks.get('thread.activated').length, 0);
		assert.equal(mock.hooks.get('app.willQuit').length, 0);
		assert.equal(mock.statusBar().disposed, true);
		assert.equal(mock.statusBar().visible, false);
		await assert.rejects(fetch(opened.url), 'servers must be closed before dispose resolves');

		// dispose() is idempotent.
		await plugin.dispose();
	});

	it('resolves the active sidebar IAB workspace when the chat workspace is not a git repo', async () => {
		alma.addWorkspace({ id: 'ws-hidden', name: 'Hidden Repo', path: repoB, showInList: false });
		alma.state.iabTargets.push({ workspaceId: 'ws-hidden', url: 'http://127.0.0.1:5000/' });
		await mock.emit('thread.activated', { threadId: 'thread-plain' });

		const result = await mock.context.commands.execute('open');
		assert.equal(result.ok, true);
		assert.equal(result.repo, repoB);
		assert.equal(result.openedInSidebar, true);
		assert.equal(alma.state.navigate.at(-1).workspace, 'ws-hidden');
	});

	it('includes Herdr workspaces and hidden workspaces in QuickPick without duplicates', async () => {
		alma.state.herdrWorkspaces.push(
			{ workspace_id: 'hc:sp1', label: 'herdr-alpha', folder: repoA },
			{ workspace_id: 'hc:sp2', label: 'herdr-beta', folder: repoB }
		);
		mock.quickPickQueue.push((items) => {
			assert.ok(items.some((item) => item.value === repoA), 'includes repoA');
			assert.ok(items.some((item) => item.value === repoB), 'includes repoB');
			assert.equal(items.filter((item) => item.value === repoA).length, 1, 'deduplicates repoA');
			return repoB;
		});

		const result = await mock.context.commands.execute('openRepo');
		assert.equal(result.ok, true);
		assert.equal(result.repo, repoB);
	});

	it('keeps command ids aligned with manifest.json', () => {
		assert.equal(COMMAND_IDS.open, `${manifest.id}.open`);
		assert.equal(COMMAND_IDS.openRepo, `${manifest.id}.openRepo`);
		assert.equal(COMMAND_IDS.refresh, `${manifest.id}.refresh`);
		assert.equal(COMMAND_IDS.stop, `${manifest.id}.stop`);
		assert.equal(manifest.contributes.components.statusBar[0].command, COMMAND_IDS.open);
		assert.equal(manifest.contributes.tools[0].id, TOOL_ID);
	});
});

describe('readConfig()', () => {
	it('falls back to documented defaults and clamps the port', () => {
		const { context } = createMockContext();
		assert.deepEqual(readConfig(context), {
			autoFollowThread: true,
			host: '127.0.0.1',
			port: 0,
			idleTimeoutMinutes: 30,
			almaApiUrl: 'http://127.0.0.1:23001',
			defaultRepo: ''
		});

		const configured = createMockContext({
			settings: {
				'gitlane.autoFollowThread': false,
				'gitlane.host': 'localhost',
				'gitlane.port': 4123,
				'gitlane.idleTimeoutMinutes': 45,
				'gitlane.almaApiUrl': 'http://127.0.0.1:24000',
				'gitlane.defaultRepo': '/tmp/repo'
			}
		});
		assert.deepEqual(readConfig(configured.context), {
			autoFollowThread: false,
			host: 'localhost',
			port: 4123,
			idleTimeoutMinutes: 45,
			almaApiUrl: 'http://127.0.0.1:24000',
			defaultRepo: '/tmp/repo'
		});

		const invalid = createMockContext({ settings: { 'gitlane.port': 70000 } });
		assert.equal(readConfig(invalid.context).port, 0);
	});
});
