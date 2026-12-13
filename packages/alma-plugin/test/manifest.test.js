import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const readJson = async (file) => JSON.parse(await fs.readFile(path.join(root, file), 'utf8'));

const manifest = await readJson('manifest.json');
const pkg = await readJson('package.json');

const SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const PLUGIN_ID = 'gitlane-sidebar';

describe('manifest.json (Alma 0.4.x plugin schema)', () => {
	it('declares identity, entry points, and engines', async () => {
		assert.equal(manifest.id, PLUGIN_ID);
		assert.equal(manifest.name, 'Gitlane Git Graph');
		assert.equal(manifest.version, '1.2.2');
		assert.equal(manifest.version, pkg.version, 'manifest version must track package.json');
		assert.match(manifest.version, SEMVER);
		assert.ok(manifest.description.length > 20, 'description should explain the plugin');
		assert.deepEqual(manifest.author, { name: 'eightHundreds' });
		assert.equal(manifest.main, 'dist/main.js');
		assert.deepEqual(manifest.engines, { alma: '^0.1.0', node: '>=18' });
		assert.deepEqual(manifest.type, ['ui', 'tool']);
		assert.deepEqual(manifest.activationEvents, ['onStartup']);
		assert.deepEqual(manifest.permissions, ['chat:read', 'notifications', 'tools:register', 'settings:write']);

		// Both entry points must exist on disk (the build runs before the tests).
		await fs.access(path.join(root, manifest.main));
		await fs.access(path.join(root, 'sidebar.html'));
	});

	it('declares a sidebar component pointing at sidebar.html', async () => {
		const sidebar = manifest.contributes.components.sidebar;
		assert.ok(Array.isArray(sidebar) && sidebar.length === 1);
		const [view] = sidebar;
		assert.deepEqual(Object.keys(view).sort(), ['component', 'icon', 'id', 'order', 'title']);
		assert.equal(view.id, 'gitlane.sidebarView');
		assert.equal(view.title, 'Git Graph');
		assert.equal(view.icon, 'git-branch');
		assert.equal(view.order, 30);
		assert.equal(view.component, 'sidebar.html');
		await fs.access(path.join(root, view.component));
	});

	it('declares a status bar button that invokes an existing command', () => {
		const statusBar = manifest.contributes.components.statusBar;
		assert.ok(Array.isArray(statusBar) && statusBar.length === 1);
		const [item] = statusBar;
		assert.equal(item.id, 'gitlane.statusBar');
		assert.equal(item.alignment, 'right');
		assert.equal(item.priority, 90);
		assert.equal(item.command, `${PLUGIN_ID}.open`);
		const commandIds = manifest.contributes.commands.map((command) => command.id);
		assert.ok(commandIds.includes(item.command), 'statusBar.command must be a declared command');
	});

	it('declares the four commands with the plugin-id prefix Alma adds automatically', () => {
		const commands = manifest.contributes.commands;
		assert.equal(commands.length, 4);
		assert.deepEqual(
			commands.map((command) => command.id),
			[`${PLUGIN_ID}.open`, `${PLUGIN_ID}.openRepo`, `${PLUGIN_ID}.refresh`, `${PLUGIN_ID}.stop`]
		);
		assert.deepEqual(
			commands.map((command) => command.title),
			[
				'Git Graph: Open in Sidebar',
				'Git Graph: Open Repository in Sidebar…',
				'Git Graph: Refresh Sidebar View',
				'Git Graph: Stop Local Server'
			]
		);
		for (const command of commands) {
			assert.ok(command.id.startsWith(`${PLUGIN_ID}.`), `${command.id} must be prefixed with the plugin id`);
			assert.equal(command.id.split('.').length, 2, 'short command names must not be double-prefixed');
		}
	});

	it('declares the open_git_graph AI tool without a plugin-id prefix', () => {
		const tools = manifest.contributes.tools;
		assert.equal(tools.length, 1);
		assert.equal(tools[0].id, 'open_git_graph');
		assert.equal(tools[0].name, 'Open Git Graph');
		assert.match(tools[0].description, /Gitlane/);
	});

	it('declares every documented setting with defaults and bounds', () => {
		const properties = manifest.contributes.configuration.properties;
		assert.deepEqual(Object.keys(properties).sort(), [
			'gitlane.almaApiUrl',
			'gitlane.autoFollowThread',
			'gitlane.defaultRepo',
			'gitlane.host',
			'gitlane.idleTimeoutMinutes',
			'gitlane.port'
		]);
		assert.equal(properties['gitlane.autoFollowThread'].type, 'boolean');
		assert.equal(properties['gitlane.autoFollowThread'].default, true);
		assert.equal(properties['gitlane.host'].type, 'string');
		assert.equal(properties['gitlane.host'].default, '127.0.0.1');
		assert.equal(properties['gitlane.port'].type, 'number');
		assert.equal(properties['gitlane.port'].default, 0);
		assert.equal(properties['gitlane.port'].minimum, 0);
		assert.equal(properties['gitlane.port'].maximum, 65535);
		assert.equal(properties['gitlane.idleTimeoutMinutes'].type, 'number');
		assert.equal(properties['gitlane.idleTimeoutMinutes'].default, 30);
		assert.equal(properties['gitlane.idleTimeoutMinutes'].minimum, 0);
		assert.equal(properties['gitlane.almaApiUrl'].type, 'string');
		assert.equal(properties['gitlane.almaApiUrl'].default, 'http://127.0.0.1:23001');
		assert.equal(properties['gitlane.defaultRepo'].type, 'string');
		assert.equal(properties['gitlane.defaultRepo'].default, '');
		for (const [key, schema] of Object.entries(properties)) {
			assert.ok(schema.description, `${key} needs a description`);
		}
	});

	it('package.json wires the workspace dependency and build scripts', () => {
		assert.equal(pkg.name, '@gitlane/alma-plugin');
		assert.equal(pkg.type, 'module');
		assert.equal(pkg.license, 'MIT');
		assert.equal(pkg.main, manifest.main);
		assert.equal(pkg.dependencies.gitlane, '*');
		assert.match(pkg.dependencies.zod, /^\^3\./);
		assert.equal(pkg.devDependencies['alma-plugin-api'], '^0.1.2');
		assert.equal(pkg.scripts.build, 'tsc -p tsconfig.json');
		assert.equal(pkg.scripts.test, 'npm run build && node --test test/*.test.js');
		assert.equal(pkg.scripts['install:alma'], 'npm run build && node scripts/install.mjs');
	});
});
