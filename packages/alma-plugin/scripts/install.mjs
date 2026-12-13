#!/usr/bin/env node
/**
 * Install (or uninstall) the Gitlane Alma plugin.
 *
 *   node scripts/install.mjs                       # symlink into ~/.config/alma/plugins/gitlane-sidebar
 *   node scripts/install.mjs --copy                # copy the runtime files instead
 *   node scripts/install.mjs --dir /tmp/plugins    # install somewhere else (tests)
 *   node scripts/install.mjs --uninstall           # remove the installed plugin
 */
import { access, cp, lstat, mkdir, readFile, rm, symlink, unlink } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PLUGIN_ID = 'gitlane-sidebar';
const DEFAULT_DIR = path.join(os.homedir(), '.config', 'alma', 'plugins', PLUGIN_ID);
const RUNTIME_FILES = ['manifest.json', 'sidebar.html', 'package.json'];
const RUNTIME_DIRS = ['dist'];

function usage() {
	return `Usage: node scripts/install.mjs [--dir <path>] [--copy] [--uninstall] [--help]

  --dir <path>   install target (default: ${DEFAULT_DIR})
  --copy         copy the runtime files instead of symlinking the package
  --uninstall    remove the installed plugin
  --help         show this message
`;
}

export function parseArgs(argv) {
	const options = { dir: DEFAULT_DIR, copy: false, uninstall: false, help: false };
	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i];
		if (arg === '--dir') {
			const value = argv[++i];
			if (!value) throw new Error('--dir needs a path');
			options.dir = path.resolve(value);
		} else if (arg.startsWith('--dir=')) {
			options.dir = path.resolve(arg.slice('--dir='.length));
		} else if (arg === '--copy') {
			options.copy = true;
		} else if (arg === '--uninstall') {
			options.uninstall = true;
		} else if (arg === '--help' || arg === '-h') {
			options.help = true;
		} else {
			throw new Error(`unknown argument: ${arg}`);
		}
	}
	return options;
}

async function exists(target) {
	try {
		await access(target);
		return true;
	} catch {
		return false;
	}
}

async function assertBuilt() {
	const manifestPath = path.join(PACKAGE_ROOT, 'manifest.json');
	const mainPath = path.join(PACKAGE_ROOT, 'dist', 'main.js');
	if (!(await exists(manifestPath))) {
		throw new Error(`manifest.json is missing at ${manifestPath}`);
	}
	let manifest;
	try {
		manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
	} catch (err) {
		throw new Error(`manifest.json is not valid JSON: ${err.message}`);
	}
	if (manifest.id !== PLUGIN_ID) throw new Error(`manifest.json id must be "${PLUGIN_ID}", found "${manifest.id}"`);
	if (!manifest.main) throw new Error('manifest.json has no "main" entry');
	if (!(await exists(mainPath))) {
		throw new Error(`manifest.main points at ${manifest.main} but ${mainPath} is missing — run "npm run build" first`);
	}
	if (!(await exists(path.join(PACKAGE_ROOT, 'sidebar.html')))) {
		throw new Error('sidebar.html is missing');
	}
	return manifest;
}

async function removeTarget(target) {
	const stat = await lstat(target).catch(() => null);
	if (!stat) return false;
	if (stat.isSymbolicLink()) await unlink(target);
	else await rm(target, { recursive: true, force: true });
	return true;
}

export async function install(options) {
	const manifest = await assertBuilt();
	await mkdir(path.dirname(options.dir), { recursive: true });
	await removeTarget(options.dir);

	// Always create a real directory at options.dir: Alma's scanPluginsDirectory()
	// uses readdirSync(..., { withFileTypes: true }) and skips entries where
	// dirent.isDirectory() is false (which includes top-level symlinks).
	await mkdir(options.dir, { recursive: true });

	if (options.copy) {
		for (const file of RUNTIME_FILES) {
			const from = path.join(PACKAGE_ROOT, file);
			if (await exists(from)) await cp(from, path.join(options.dir, file));
		}
		for (const dir of RUNTIME_DIRS) {
			const from = path.join(PACKAGE_ROOT, dir);
			if (await exists(from)) await cp(from, path.join(options.dir, dir), { recursive: true });
		}
	} else {
		for (const file of RUNTIME_FILES) {
			const from = path.join(PACKAGE_ROOT, file);
			if (await exists(from)) await symlink(from, path.join(options.dir, file));
		}
		for (const dir of RUNTIME_DIRS) {
			const from = path.join(PACKAGE_ROOT, dir);
			if (await exists(from)) await symlink(from, path.join(options.dir, dir), 'junction');
		}
	}

	// Reuse the monorepo's hoisted node_modules so `gitlane`, `zod`, and
	// `monaco-editor` resolve when Alma loads the plugin from ~/.config/alma/plugins.
	const modules = path.join(PACKAGE_ROOT, '..', '..', 'node_modules');
	if (await exists(modules)) {
		await symlink(modules, path.join(options.dir, 'node_modules'), 'junction').catch(() => {});
	}

	return { target: options.dir, copy: options.copy, manifest };
}

export async function uninstall(options) {
	const removed = await removeTarget(options.dir);
	return { target: options.dir, removed };
}

export function nextSteps(options) {
	return [
		`Installed ${PLUGIN_ID} at ${options.target}${options.copy ? ' (copy)' : ' (symlink)'}.`,
		'',
		'Next steps:',
		'  1. Restart Alma, or POST http://127.0.0.1:23001/api/plugins/refresh',
		'  2. Alma → Settings → Plugins should list "Gitlane Git Graph"',
		'  3. Run "Git Graph: Open in Sidebar" from the command palette, or click the Git Graph status bar button'
	].join('\n');
}

async function main(argv) {
	let options;
	try {
		options = parseArgs(argv);
	} catch (err) {
		console.error(`${err.message}\n\n${usage()}`);
		process.exitCode = 1;
		return;
	}
	if (options.help) {
		console.log(usage());
		return;
	}
	if (options.uninstall) {
		const result = await uninstall(options);
		console.log(
			result.removed
				? `Removed ${PLUGIN_ID} from ${result.target}. Restart Alma to unload it.`
				: `Nothing installed at ${result.target}.`
		);
		return;
	}
	const result = await install(options);
	console.log(nextSteps({ target: result.target, copy: result.copy }));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	main(process.argv.slice(2)).catch((err) => {
		console.error(`install failed: ${err.message}`);
		process.exitCode = 1;
	});
}
