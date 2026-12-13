import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { GitlaneServerManager, buildEmbedUrl } from '../dist/server-manager.js';
import { createRepo, removeRepo } from './helpers.js';

function freePort() {
	return new Promise((resolve, reject) => {
		const server = net.createServer();
		server.once('error', reject);
		server.listen(0, '127.0.0.1', () => {
			const { port } = server.address();
			server.close(() => resolve(port));
		});
	});
}

describe('buildEmbedUrl', () => {
	it('adds ?embed=alma and an optional theme', () => {
		assert.equal(buildEmbedUrl('http://127.0.0.1:4000/'), 'http://127.0.0.1:4000/?embed=alma');
		assert.equal(buildEmbedUrl('http://127.0.0.1:4000/', 'dark'), 'http://127.0.0.1:4000/?embed=alma&theme=dark');
		assert.equal(buildEmbedUrl('http://127.0.0.1:4000/?x=1', 'light'), 'http://127.0.0.1:4000/?x=1&embed=alma&theme=light');
		// only real themes are forwarded
		assert.equal(buildEmbedUrl('http://127.0.0.1:4000/', undefined), 'http://127.0.0.1:4000/?embed=alma');
	});
});

describe('GitlaneServerManager', () => {
	let repoA;
	let repoB;

	before(async () => {
		repoA = await createRepo('alpha');
		repoB = await createRepo('beta');
	});

	after(async () => {
		await removeRepo(repoA);
		await removeRepo(repoB);
	});

	it('starts, serves health and the embed UI, reuses the server, and stops cleanly', async () => {
		const manager = new GitlaneServerManager({ host: '127.0.0.1', port: 0, theme: 'dark' });
		try {
			const started = await manager.start(repoA);
			assert.equal(started.repo, repoA);
			assert.match(started.url, /^http:\/\/127\.0\.0\.1:\d+\/$/);
			assert.equal(started.embedUrl, `${started.url}?embed=alma&theme=dark`);
			assert.equal(manager.embedUrl(repoA), started.embedUrl);
			assert.deepEqual(manager.repos, [repoA]);

			const health = await (await fetch(`${started.url}api/health`)).json();
			assert.equal(health.ok, true);
			assert.equal(health.repo, repoA);
			assert.equal(health.branch, 'main');

			const page = await (await fetch(started.embedUrl)).text();
			assert.match(page, /<!doctype html>/i);
			assert.match(page, /csrf-token/);

			// A second start for the same repo reuses the listening server.
			const again = await manager.start(repoA);
			assert.equal(again.url, started.url);
			assert.equal(manager.size, 1);

			// Repos that were never started have no embed URL.
			assert.equal(manager.embedUrl(repoB), undefined);

			await manager.stop(repoA);
			assert.equal(manager.size, 0);
			await assert.rejects(fetch(started.url), 'stopped server must refuse connections');
		} finally {
			await manager.dispose();
		}
	});

	it('shares one in-flight start between concurrent callers', async () => {
		const manager = new GitlaneServerManager({ host: '127.0.0.1', port: 0 });
		try {
			const [first, second] = await Promise.all([manager.ensure(repoA), manager.ensure(repoA)]);
			assert.equal(first.url, second.url);
			assert.equal(manager.size, 1);
		} finally {
			await manager.dispose();
		}
	});

	it('serves a second repository on its own port', async () => {
		const manager = new GitlaneServerManager({ host: '127.0.0.1', port: 0, theme: () => 'light' });
		try {
			const alpha = await manager.start(repoA);
			const beta = await manager.start(repoB);
			assert.notEqual(alpha.port, beta.port);
			assert.equal(manager.size, 2);
			assert.deepEqual(manager.repos.sort(), [repoA, repoB].sort());
			assert.equal(manager.embedUrl(repoB), `${beta.url}?embed=alma&theme=light`);
			const health = await (await fetch(`${beta.url}api/health`)).json();
			assert.equal(health.repo, repoB);
			// stopping one leaves the other running
			await manager.stop(repoA);
			assert.deepEqual(manager.repos, [repoB]);
			assert.equal((await (await fetch(`${beta.url}api/health`)).json()).repo, repoB);
		} finally {
			await manager.dispose();
		}
	});

	it('releases a fixed port before binding another repository', async () => {
		// Grab a free port, then force the manager onto it.
		const port = await freePort();

		const manager = new GitlaneServerManager({ host: '127.0.0.1', port });
		try {
			const alpha = await manager.start(repoA);
			assert.equal(alpha.port, port);

			const beta = await manager.start(repoB);
			assert.equal(beta.port, port, 'the fixed port is reused for the new repo');
			assert.equal(manager.size, 1);
			assert.deepEqual(manager.repos, [repoB]);
			// The same port now serves the new repo instead of the old one.
			assert.equal((await (await fetch(`${beta.url}api/health`)).json()).repo, repoB);
		} finally {
			await manager.dispose();
		}
	});

	it('stopAll closes every server and dispose refuses new ones', async () => {
		const manager = new GitlaneServerManager({ host: '127.0.0.1', port: 0 });
		const alpha = await manager.start(repoA);
		const beta = await manager.start(repoB);
		await manager.stopAll();
		assert.equal(manager.size, 0);
		await assert.rejects(fetch(alpha.url));
		await assert.rejects(fetch(beta.url));

		// stopAll is not terminal: the manager can serve again…
		const restarted = await manager.start(repoA);
		assert.equal(manager.size, 1);
		await manager.dispose();
		// …but dispose is.
		assert.equal(manager.closed, true);
		await assert.rejects(manager.start(repoB), /disposed/);
		assert.equal(manager.repos.length, 0);
		await assert.rejects(fetch(restarted.url));
	});

	it('rejects paths that are not git repositories', async () => {
		const manager = new GitlaneServerManager({ host: '127.0.0.1', port: 0 });
		try {
			await assert.rejects(manager.start('/definitely/not/a/git/repo'));
			assert.equal(manager.size, 0);
		} finally {
			await manager.dispose();
		}
	});
});
