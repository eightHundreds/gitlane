import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const execFileAsync = promisify(execFile);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const script = path.join(root, 'scripts', 'install.mjs');

async function run(args, scriptPath = script) {
	const { stdout, stderr } = await execFileAsync(process.execPath, [scriptPath, ...args], {
		cwd: path.dirname(scriptPath),
		encoding: 'utf8'
	});
	return { stdout, stderr };
}

describe('scripts/install.mjs', () => {
	let tmp;

	before(async () => {
		tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'gitlane-alma-install-')));
	});

	after(async () => {
		await fs.rm(tmp, { recursive: true, force: true });
	});

	it('installs a real directory with linked runtime files and uninstalls it', async () => {
		const target = path.join(tmp, 'plugins', 'gitlane-sidebar');
		const { stdout } = await run(['--dir', target]);
		assert.match(stdout, /Installed gitlane-sidebar at .*gitlane-sidebar \(symlink\)/);
		assert.match(stdout, /api\/plugins\/refresh/);
		assert.match(stdout, /Settings → Plugins/);

		// Alma scans ~/.config/alma/plugins using dirent.isDirectory(), so the
		// top-level plugin folder itself must be a real directory (not a symlink).
		const stat = await fs.lstat(target);
		assert.ok(stat.isDirectory() && !stat.isSymbolicLink(), 'top-level plugin dir must be a real directory');
		assert.ok((await fs.lstat(path.join(target, 'dist'))).isSymbolicLink(), 'dist is symlinked for live rebuilds');
		assert.equal(await fs.realpath(path.join(target, 'dist')), await fs.realpath(path.join(root, 'dist')));
		assert.equal(
			await fs.realpath(path.join(target, 'node_modules')),
			await fs.realpath(path.join(root, '..', '..', 'node_modules'))
		);

		const manifest = JSON.parse(await fs.readFile(path.join(target, 'manifest.json'), 'utf8'));
		assert.equal(manifest.id, 'gitlane-sidebar');
		assert.equal(manifest.main, 'dist/main.js');
		await fs.access(path.join(target, 'dist', 'main.js'));
		await fs.access(path.join(target, 'sidebar.html'));

		const removed = await run(['--dir', target, '--uninstall']);
		assert.match(removed.stdout, /Removed gitlane-sidebar/);
		await assert.rejects(fs.access(target), 'uninstall must remove the plugin directory');

		const again = await run(['--dir', target, '--uninstall']);
		assert.match(again.stdout, /Nothing installed/);
	});

	it('copies the runtime files with --copy (and links node_modules)', async () => {
		const target = path.join(tmp, 'copied', 'gitlane-sidebar');
		const { stdout } = await run(['--dir', target, '--copy']);
		assert.match(stdout, /\(copy\)/);

		const stat = await fs.lstat(target);
		assert.ok(stat.isDirectory(), '--copy installs a real directory');
		for (const file of ['manifest.json', 'sidebar.html', 'package.json']) {
			await fs.access(path.join(target, file));
		}
		for (const file of ['main.js', 'main.d.ts', 'server-manager.js', 'alma-client.js', 'index.js']) {
			await fs.access(path.join(target, 'dist', file));
		}
		// A copy still needs `gitlane`, `zod`, … so it reuses the monorepo's modules.
		const modules = path.join(target, 'node_modules');
		const modulesStat = await fs.lstat(modules);
		assert.ok(modulesStat.isSymbolicLink());
		assert.equal(await fs.realpath(modules), await fs.realpath(path.join(root, '..', '..', 'node_modules')));

		await run(['--dir', target, '--uninstall']);
		await assert.rejects(fs.access(target));
	});

	it('replaces a previous installation in the same directory', async () => {
		const target = path.join(tmp, 'replace', 'gitlane-sidebar');
		await run(['--dir', target]);
		assert.ok((await fs.lstat(path.join(target, 'dist'))).isSymbolicLink());
		await run(['--dir', target, '--copy']);
		const distStat = await fs.lstat(path.join(target, 'dist'));
		assert.ok(distStat.isDirectory() && !distStat.isSymbolicLink(), 'a linked dist is replaced by the copy');
		await run(['--dir', target, '--uninstall']);
	});

	it('prints usage and rejects unknown flags', async () => {
		const help = await run(['--help']);
		assert.match(help.stdout, /Usage: node scripts\/install\.mjs/);
		assert.match(help.stdout, /--uninstall/);

		await assert.rejects(run(['--bogus']), (err) => {
			assert.match(err.stderr, /unknown argument: --bogus/);
			assert.match(err.stderr, /Usage:/);
			return true;
		});
	});

	it('refuses to install when the plugin has not been built', async () => {
		const fake = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'gitlane-alma-nobuild-')));
		try {
			await fs.mkdir(path.join(fake, 'scripts'), { recursive: true });
			await fs.copyFile(script, path.join(fake, 'scripts', 'install.mjs'));
			await fs.copyFile(path.join(root, 'manifest.json'), path.join(fake, 'manifest.json'));
			await fs.copyFile(path.join(root, 'sidebar.html'), path.join(fake, 'sidebar.html'));

			await assert.rejects(run(['--dir', path.join(fake, 'out')], path.join(fake, 'scripts', 'install.mjs')), (err) => {
				assert.match(err.stderr, /npm run build/);
				return true;
			});
			await assert.rejects(fs.access(path.join(fake, 'out')));
		} finally {
			await fs.rm(fake, { recursive: true, force: true });
		}
	});
});
