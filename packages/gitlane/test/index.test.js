import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createFixtureRepo, gitRaw } from './helpers.js';
// Self-reference resolves through the package.json "exports" map, i.e. exactly
// the specifier a consumer such as packages/alma-plugin would use.
import {
	createGitGraphServer,
	allowedWriteOrigins,
	formatListenUrl,
	getCommits,
	getCommitDetails,
	getCommitComparison,
	getFileAtRevision,
	getFileDiffSides,
	getRepoInfo,
	getTagDetails,
	GitError,
	listenGitGraph,
	MAX_WRITE_BODY,
	monacoMinDir,
	mutationAllowed,
	resolveRepo,
	UNCOMMITTED
} from 'gitlane';
import { listenGitGraph as listenFromSubpath } from 'gitlane/server';
import { getRepoInfo as getRepoInfoSubpath, resolveRepo as resolveRepoSubpath } from 'gitlane/git';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

describe('programmatic entry point (package "gitlane")', () => {
	it('exports the documented server API', () => {
		for (const fn of [
			createGitGraphServer,
			listenGitGraph,
			formatListenUrl,
			monacoMinDir,
			mutationAllowed,
			allowedWriteOrigins
		]) {
			assert.equal(typeof fn, 'function');
		}
		assert.equal(MAX_WRITE_BODY, 64 * 1024);
	});

	it('exports the documented git API', () => {
		for (const fn of [
			resolveRepo,
			getRepoInfo,
			getCommits,
			getCommitDetails,
			getCommitComparison,
			getFileAtRevision,
			getFileDiffSides,
			getTagDetails
		]) {
			assert.equal(typeof fn, 'function');
		}
		assert.equal(UNCOMMITTED, '*');
		assert.equal(typeof GitError, 'function');
	});

	it('subpath exports resolve to the same implementations', () => {
		assert.equal(listenFromSubpath, listenGitGraph);
		assert.equal(getRepoInfoSubpath, getRepoInfo);
		assert.equal(resolveRepoSubpath, resolveRepo);
	});

	it('package manifest exposes main, types, exports and bin', async () => {
		const pkg = JSON.parse(await fs.readFile(path.join(ROOT, 'package.json'), 'utf8'));
		assert.equal(pkg.name, 'gitlane');
		assert.equal(pkg.main, 'dist/index.js');
		assert.equal(pkg.types, 'dist/index.d.ts');
		assert.equal(pkg.bin.gitlane, 'dist/cli.js');
		assert.equal(pkg.exports['.'].default, './dist/index.js');
		assert.equal(pkg.exports['.'].types, './dist/index.d.ts');
		assert.equal(pkg.exports['./server'].default, './dist/server.js');
		assert.equal(pkg.exports['./git'].default, './dist/git.js');
		assert.equal(pkg.exports['./cli'].default, './dist/cli.js');
		assert.equal(pkg.exports['./package.json'], './package.json');
		assert.deepEqual(pkg.files, ['dist', 'LICENSE', 'README.md']);
		assert.equal(pkg.publishConfig.access, 'public');
		assert.equal(pkg.type, 'module');
		assert.ok(pkg.engines.node);
	});

	it('declares the moved-package layout on disk', async () => {
		for (const entry of ['src/index.ts', 'src/server.ts', 'src/git.ts', 'ui/vite.config.ts', 'tsconfig.json', 'LICENSE', 'README.md']) {
			await fs.access(path.join(ROOT, entry));
		}
		// The build output the exports map points at must exist.
		for (const entry of ['dist/index.js', 'dist/index.d.ts', 'dist/server.js', 'dist/git.js', 'dist/cli.js', 'dist/ui/index.html']) {
			await fs.access(path.join(ROOT, entry));
		}
	});

	describe('library server inside a consumer-shaped cwd', () => {
		let fx;
		let listening;

		after(async () => {
			if (listening?.server) await new Promise((resolve) => listening.server.close(resolve));
			if (fx?.repo) await fs.rm(fx.repo, { recursive: true, force: true });
		});

		it('serves the UI and APIs without relying on process.cwd()', async () => {
			fx = await createFixtureRepo();
			const previousCwd = process.cwd();
			// A library consumer runs from its own directory, never packages/gitlane.
			process.chdir(path.dirname(fx.repo));
			try {
				assert.equal(await resolveRepo(fx.repo), await fs.realpath(fx.repo));
				listening = await listenGitGraph({ repo: fx.repo, host: '127.0.0.1', port: 0 });
				assert.equal(listening.host, '127.0.0.1');
				assert.ok(listening.port > 0);
				assert.equal(listening.url, formatListenUrl('127.0.0.1', listening.port));
				assert.ok(listening.csrfToken.length >= 32);

				const health = await (await fetch(listening.url + 'api/health')).json();
				assert.equal(health.ok, true);
				assert.equal(health.branch, 'main');

				const page = await (await fetch(listening.url)).text();
				assert.match(page, /Gitlane/);
				assert.match(page, /\/assets\/index-[^"]+\.js/);
				assert.ok(!page.includes('%%CSRF_TOKEN%%'));

				const commits = await getCommits(fx.repo, {});
				assert.ok(commits.commits.some((c) => c.hash === fx.hashes.merge));
				assert.equal((await gitRaw(fx.repo, ['rev-parse', '--abbrev-ref', 'HEAD'])).trim(), 'main');
			} finally {
				process.chdir(previousCwd);
			}
		});
	});
});
