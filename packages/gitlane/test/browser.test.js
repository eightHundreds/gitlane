import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createEmptyRepo, createFixtureRepo } from './helpers.js';
import { listenGitGraph } from './spawn-server.js';

const MONACO_CDN_BASES = [
	'https://cdn.jsdelivr.net/npm/monaco-editor@0.52.2/min',
	'https://fastly.jsdelivr.net/npm/monaco-editor@0.52.2/min',
	'https://registry.npmmirror.com/monaco-editor/0.52.2/files/min',
	'https://cdn.bootcdn.net/ajax/libs/monaco-editor/0.52.2/min',
	'https://unpkg.com/monaco-editor@0.52.2/min',
	'https://cdnjs.cloudflare.com/ajax/libs/monaco-editor/0.52.2/min',
	'https://gcore.jsdelivr.net/npm/monaco-editor@0.52.2/min'
];
const localMonacoDir = fileURLToPath(new URL('../../../node_modules/monaco-editor/min/', import.meta.url));
const monacoContentTypes = {
	'.js': 'text/javascript; charset=utf-8',
	'.css': 'text/css; charset=utf-8',
	'.json': 'application/json; charset=utf-8',
	'.ttf': 'font/ttf'
};

async function newPage(browser, options, { blockedCdns = [] } = {}) {
	const page = await browser.newPage(options);
	const localMonaco = await fs.stat(path.join(localMonacoDir, 'vs', 'loader.js')).then(() => true, () => false);
	if (localMonaco) {
		for (const cdnBase of MONACO_CDN_BASES) {
			await page.route(cdnBase + '/**', async (route) => {
				if (blockedCdns.includes(cdnBase)) {
					await route.abort('failed');
					return;
				}
				const pathname = new URL(route.request().url()).pathname;
				const base = new URL(cdnBase).pathname;
				const rel = decodeURIComponent(pathname.slice(base.length + 1));
				const file = path.resolve(localMonacoDir, rel);
				const root = path.resolve(localMonacoDir);
				if (!file.startsWith(root + path.sep)) {
					await route.fulfill({ status: 404 });
					return;
				}
				try {
					const body = await fs.readFile(file);
					await route.fulfill({
						status: 200,
						body,
						contentType: monacoContentTypes[path.extname(file)] || 'application/octet-stream',
						headers: { 'access-control-allow-origin': '*' }
					});
				} catch {
					await route.fulfill({ status: 404 });
				}
			});
		}
	}
	return page;
}

async function graphPage(browser, colorScheme = 'dark') {
	const page = await newPage(browser, { viewport: { width: 1400, height: 900 }, colorScheme });
	await page.emulateMedia({ colorScheme });
	return page;
}

async function openSettings(page) {
	await page.click('#settingsBtn');
	await page.waitForSelector('#settingsDialog:not([hidden])');
}

async function closeSettings(page) {
	await page.click('#settingsClose');
	await page.waitForFunction(() => document.getElementById('settingsDialog')?.hidden === true);
}

async function drawerBox(page) {
	return page.evaluate(() => {
		const overlay = document.getElementById('diffOverlay');
		const drawer = document.getElementById('diffDrawer');
		const box = drawer.getBoundingClientRect();
		return {
			open: overlay.classList.contains('open'),
			hidden: overlay.hidden,
			fullscreen: overlay.classList.contains('fullscreen'),
			fullLabel: document.getElementById('diffFull')?.textContent,
			top: Math.round(box.top),
			bottom: Math.round(box.bottom),
			height: Math.round(box.height),
			vh: window.innerHeight,
			vw: window.innerWidth
		};
	});
}

async function waitForDrawerFullscreen(page) {
	await page.waitForFunction(() => {
		const overlay = document.getElementById('diffOverlay');
		const box = document.getElementById('diffDrawer')?.getBoundingClientRect();
		return (
			overlay?.classList.contains('fullscreen') &&
			box &&
			box.top <= 1 &&
			box.height >= window.innerHeight - 2
		);
	}, null, { timeout: 2000 });
	return drawerBox(page);
}

describe('browser graph + Monaco (playwright if available)', () => {
	let fx;
	let listening;
	let chromium;

	before(async () => {
		try {
			({ chromium } = await import('playwright'));
		} catch {
			chromium = null;
			return;
		}
		fx = await createFixtureRepo();
		listening = await listenGitGraph({ repo: fx.repo, host: '127.0.0.1', port: 0 });
	});

	after(async () => {
		if (listening?.server) await new Promise((resolve) => listening.server.close(resolve));
		if (fx?.repo) await fs.rm(fx.repo, { recursive: true, force: true });
	});

	it('renders filled graph, fixture subjects, and Monaco both-side contents', async (t) => {
		if (!chromium) {
			t.skip('playwright is not installed');
			return;
		}
		let browser;
		try {
			browser = await chromium.launch({ headless: true });
		} catch (err) {
			t.skip(`chromium unavailable: ${err.message}`);
			return;
		}
		const page = await graphPage(browser);
		const errors = [];
		page.on('pageerror', (err) => errors.push(String(err)));
		try {
			await page.goto(listening.url, { waitUntil: 'networkidle' });
			await page.waitForSelector('tr.commit', { timeout: 10000 });
			const info = await page.evaluate(() => {
				const svg = document.getElementById('commitGraph');
				return {
					circles: svg ? svg.querySelectorAll('circle').length : 0,
					paths: svg ? svg.querySelectorAll('path').length : 0,
					height: svg ? Number(svg.getAttribute('height') || 0) : 0,
					subjects: [...document.querySelectorAll('tr.commit .text')].map((el) => el.textContent)
				};
			});
			assert.ok(info.circles >= 4, `expected many vertices, got ${info.circles}`);
			assert.ok(info.paths >= 2, `expected parent lanes, got ${info.paths}`);
			assert.ok(info.height > 80);
			assert.ok(info.subjects.includes('merge feature into main'));
			assert.ok(info.subjects.includes('add feature work'));

			await page.locator('tr.commit', { hasText: 'add feature work' }).click();
			await page.waitForSelector('#cdvFiles .file-row', { timeout: 8000 });
			const inline = await page.evaluate(() => {
				const row = [...document.querySelectorAll('tr.commit')].find(
					(r) => r.querySelector('.text')?.textContent === 'add feature work'
				);
				const next = row?.nextElementSibling;
				const appKids = [...document.getElementById('app').children].map((el) => el.id);
				return {
					cdvIsNextRow: next?.id === 'cdvRow',
					cdvInsideTable: Boolean(document.querySelector('#commitTable #cdvRow')),
					appHasDockedCdv: appKids.includes('cdv')
				};
			});
			assert.ok(inline.cdvIsNextRow && inline.cdvInsideTable, `details must sit under the clicked commit: ${JSON.stringify(inline)}`);
			assert.equal(inline.appHasDockedCdv, false);
			const featureHash = await page.locator('tr.commit', { hasText: 'add feature work' }).getAttribute('data-hash');
			assert.equal(featureHash, fx.hashes.feature);
			const summary = await page.locator('#cdvSummary').innerText();
			assert.ok(summary.includes(featureHash), `inline details must show the full hash, got: ${summary}`);
			assert.match(summary, /Parents:/);
			assert.match(summary, /Author:/);
			assert.match(summary, /Fixture User/);
			await openSettings(page);
			await page.click('#cdvViewTree');
			await closeSettings(page);
			await page.waitForSelector('#cdvFiles .file-tree');
			await openSettings(page);
			const tree = await page.evaluate(() => ({
				active: document.getElementById('cdvViewTree')?.classList.contains('active'),
				leaves: [...document.querySelectorAll('#cdvFiles .gitDiffPossible .tree-name')].map((el) => el.textContent)
			}));
			await closeSettings(page);
			assert.equal(tree.active, true);
			assert.ok(tree.leaves.includes('README.md'));
			assert.ok(tree.leaves.every((n) => n && !n.includes('/')), `tree leaves must be basenames: ${tree.leaves.join(',')}`);
			assert.equal(await page.evaluate(() => localStorage.getItem('gitlane-file-view')), 'tree');
			await page.reload({ waitUntil: 'networkidle' });
			await page.waitForSelector('tr.commit', { timeout: 10000 });
			await page.locator('tr.commit', { hasText: 'add feature work' }).click();
			await page.waitForSelector('#cdvFiles .file-tree', { timeout: 8000 });
			await openSettings(page);
			assert.ok(
				await page.locator('#cdvViewTree').evaluate((el) => el.classList.contains('active')),
				'tree view must be restored after reload'
			);
			await page.click('#cdvViewList');
			await closeSettings(page);
			await page.locator('#cdvFiles .file-row', { hasText: 'README.md' }).click();
			await page.waitForSelector('.monaco-diff-editor.side-by-side', { timeout: 15000 });
			await page.waitForTimeout(800);
			const diffUi = await page.evaluate(() => {
				const host = document.getElementById('monacoHost');
				const hostBox = host ? host.getBoundingClientRect() : { width: 0, height: 0 };
				const norm = (s) => String(s || '').replace(/\u00a0/g, ' ');
				const panes = [...document.querySelectorAll('.editor.original, .editor.modified')].map((el) => {
					const box = el.getBoundingClientRect();
					return { w: Math.round(box.width), h: Math.round(box.height), text: norm(el.innerText) };
				});
				const visiblePanes = panes.filter((p) => p.w > 200 && p.h > 120);
				const models = window.monaco?.editor?.getModels?.().map((m) => m.getValue()) || [];
				const line = document.querySelector('.monaco-editor .view-line');
				let contrastOk = false;
				if (line) {
					const color = getComputedStyle(line).color;
					const m = color.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
					if (m) contrastOk = Number(m[1]) + Number(m[2]) + Number(m[3]) > 300;
				}
				return {
					hostW: Math.round(hostBox.width),
					hostH: Math.round(hostBox.height),
					paneCount: panes.length,
					visiblePanes: visiblePanes.length,
					leftVisible: visiblePanes.some((p) => p.text.includes('hello world')),
					rightVisible: visiblePanes.some((p) => p.text.includes('hello feature')),
					contrastOk,
					models
				};
			});
			assert.ok(diffUi.hostW > 800 && diffUi.hostH > 300, `diff surface too small: ${JSON.stringify(diffUi)}`);
			assert.ok(diffUi.visiblePanes >= 2, `expected two laid-out Monaco panes, got ${JSON.stringify(diffUi)}`);
			assert.ok(diffUi.leftVisible && diffUi.rightVisible, 'both revision texts must be visible on screen, not only in models');
			assert.ok(diffUi.contrastOk, 'diff text must not be dark-on-dark');
			assert.ok(diffUi.models.some((text) => text.includes('hello world')), 'left revision missing');
			assert.ok(diffUi.models.some((text) => text.includes('hello feature')), 'right revision missing');

			const sheet = await drawerBox(page);
			assert.equal(sheet.open, true);
			assert.equal(sheet.hidden, false);
			assert.equal(sheet.fullscreen, false);
			assert.equal(sheet.fullLabel, 'Full screen');
			assert.ok(sheet.top > 80, `drawer must leave the graph visible above it: ${JSON.stringify(sheet)}`);
			assert.ok(Math.abs(sheet.bottom - sheet.vh) <= 2, `drawer must sit on the bottom edge: ${JSON.stringify(sheet)}`);
			assert.ok(
				sheet.height > 300 && sheet.height < sheet.vh - 40,
				`drawer should be a bottom sheet, not full viewport: ${JSON.stringify(sheet)}`
			);

			await page.click('#diffFull');
			const full = await waitForDrawerFullscreen(page);
			assert.equal(full.fullscreen, true);
			assert.equal(full.fullLabel, 'Exit full screen');
			assert.ok(full.top <= 1, `fullscreen drawer must cover the top edge: ${JSON.stringify(full)}`);
			assert.ok(full.height >= full.vh - 2, `fullscreen drawer must fill the viewport: ${JSON.stringify(full)}`);

			await page.click('#diffFull');
			await page.waitForFunction(
				() => !document.getElementById('diffOverlay')?.classList.contains('fullscreen'),
				null,
				{ timeout: 2000 }
			);

			await page.setViewportSize({ width: 390, height: 720 });
			await page.waitForFunction(() => {
				const box = document.getElementById('diffDrawer')?.getBoundingClientRect();
				return box && Math.abs(box.bottom - window.innerHeight) <= 2 && box.top > 40;
			}, null, { timeout: 2000 });
			const mobileSheet = await drawerBox(page);
			assert.ok(mobileSheet.top > 40, `mobile drawer must leave room above: ${JSON.stringify(mobileSheet)}`);
			assert.ok(
				Math.abs(mobileSheet.bottom - mobileSheet.vh) <= 2,
				`mobile drawer must sit on the bottom: ${JSON.stringify(mobileSheet)}`
			);
			assert.ok(
				mobileSheet.height < mobileSheet.vh - 20,
				`mobile drawer should not start fullscreen: ${JSON.stringify(mobileSheet)}`
			);
			await page.click('#diffFull');
			await waitForDrawerFullscreen(page);
			await page.click('#diffFull');
			await page.setViewportSize({ width: 1400, height: 900 });

			await page.locator('#diffClose').click();
			await page.waitForFunction(() => document.getElementById('diffOverlay')?.hidden, null, { timeout: 2000 });
			await page.locator('tr.commit', { hasText: 'merge feature into main' }).click({
				modifiers: ['ControlOrMeta']
			});
			await page.waitForFunction(() => document.querySelector('#cdvSummary h3')?.textContent === 'Compare');
			const compareCount = await page.locator('#cdvFiles .file-row').count();
			assert.ok(compareCount > 0, 'compare must list changed files');
			const compareSummary = await page.locator('#cdvSummary').innerText();
			assert.match(compareSummary, /From:/);
			assert.match(compareSummary, /To:/);

			await page.route('**/api/diff?*', async (route) => {
				await route.fulfill({
					status: 400,
					contentType: 'application/json; charset=utf-8',
					body: JSON.stringify({ error: 'diff load failed for test' })
				});
			});
			await page.locator('#cdvFiles .file-row').first().click();
			await page.waitForSelector('#errorBanner:not([hidden])', { timeout: 8000 });
			assert.match(await page.locator('#errorBanner').innerText(), /diff load failed for test/);
			await page.unroute('**/api/diff?*');

			await page.locator('tr.commit', { hasText: 'merge feature into main' }).click({ button: 'right' });
			await page.locator('#contextMenu button', { hasText: 'Create branch' }).click();
			await page.fill('#branchName', 'main');
			await page.click('#dialogOk');
			await page.waitForFunction(
				() =>
					document.querySelector('#errorBanner') &&
					!document.querySelector('#errorBanner').hidden &&
					/already exists|fatal/i.test(document.querySelector('#errorBanner').textContent || '')
			);
			assert.equal(errors.length, 0, errors.join('\n'));
		} finally {
			await browser.close();
		}
	});

	it('falls back to the next CDN when the first CDN fails', async (t) => {
		if (!chromium) {
			t.skip('playwright is not installed');
			return;
		}
		let browser;
		try {
			browser = await chromium.launch({ headless: true });
		} catch (err) {
			t.skip(`chromium unavailable: ${err.message}`);
			return;
		}
		const page = await newPage(browser, { viewport: { width: 1400, height: 900 } }, { blockedCdns: [MONACO_CDN_BASES[0]] });
		try {
			await page.goto(listening.url);
			await page.locator('tr.commit', { hasText: 'add feature work' }).click();
			await page.waitForSelector('#cdvFiles .file-row', { timeout: 8000 });
			await page.locator('#cdvFiles .file-row', { hasText: 'README.md' }).click();
			await page.waitForSelector('.monaco-diff-editor.side-by-side', { timeout: 15000 });
			const result = await page.evaluate(() => ({
				base: window.__monacoCdnBase,
				models: window.monaco?.editor?.getModels?.().map((m) => m.getValue()) || []
			}));
			assert.equal(result.base, MONACO_CDN_BASES[1]);
			assert.ok(result.models.some((value) => value.includes('hello feature')), `unexpected models: ${JSON.stringify(result.models)}`);
		} finally {
			await browser.close();
		}
	});

	it('right-clicking combined origin/main pill opens the remote-branch menu', async (t) => {
		if (!chromium) {
			t.skip('playwright is not installed');
			return;
		}
		let browser;
		try {
			browser = await chromium.launch({ headless: true });
		} catch (err) {
			t.skip(`chromium unavailable: ${err.message}`);
			return;
		}
		const page = await graphPage(browser);
		try {
			await page.goto(listening.url, { waitUntil: 'networkidle' });
			await page.waitForSelector('tr.commit', { timeout: 10000 });
			const nested = await page.evaluate(() => {
				const origin = document.querySelector('.gitRef.head .gitRef[data-ref-type="remote"]');
				return origin
					? { name: origin.getAttribute('data-name'), text: origin.textContent }
					: null;
			});
			assert.ok(nested, 'combined local+remote pill must nest a remote gitRef');
			assert.equal(nested.name, 'origin/main');
			assert.equal(nested.text, 'origin');
			await page.locator('.gitRef.head .gitRef[data-ref-type="remote"]').click({ button: 'right' });
			await page.waitForSelector('#contextMenu button', { timeout: 5000 });
			const labels = await page.locator('#contextMenu button').allTextContents();
			assert.ok(
				labels.some((l) => /Delete remote branch/i.test(l)),
				`expected remote menu, got: ${labels.join(' | ')}`
			);
			assert.ok(labels.some((l) => /Pull into current branch/i.test(l)));
			assert.ok(labels.some((l) => /Fetch into local branch/i.test(l)));
			assert.equal(
				labels.some((l) => /Rename branch/i.test(l)),
				false,
				'combined origin suffix must not open the local-head menu'
			);
		} finally {
			await browser.close();
		}
	});

	it('right-clicking the toolbar branch label or branch commit renames the branch', async (t) => {
		if (!chromium) {
			t.skip('playwright is not installed');
			return;
		}
		let browser;
		let isolated;
		let isoServer;
		try {
			browser = await chromium.launch({ headless: true });
		} catch (err) {
			t.skip(`chromium unavailable: ${err.message}`);
			return;
		}
		try {
			isolated = await createFixtureRepo();
			isoServer = await listenGitGraph({ repo: isolated.repo, host: '127.0.0.1', port: 0 });
			const page = await graphPage(browser);
			await page.goto(isoServer.url, { waitUntil: 'networkidle' });
			await page.waitForSelector('tr.commit', { timeout: 10000 });

			const toolbarMenu = await menuLabels(page, page.locator('#branchLabel'));
			for (const label of ['Rename branch', 'Copy branch name']) {
				assert.ok(toolbarMenu.some((l) => l.includes(label)), `toolbar branch menu missing ${label}: ${toolbarMenu.join(' | ')}`);
			}
			await page.locator('#contextMenu button', { hasText: 'Rename branch' }).click();
			await page.waitForSelector('#dialog:not([hidden])');
			assert.equal(await page.inputValue('#rnName'), 'main');
			await page.fill('#rnName', 'trunk');
			await page.click('#dialogOk');
			await page.waitForFunction(() => document.getElementById('dialog')?.hidden !== false);
			await page.waitForFunction(() => document.getElementById('branchLabel')?.textContent?.trim() === 'trunk');
			const commits = await (await fetch(new URL('/api/commits', isoServer.url))).json();
			assert.equal(commits.branch, 'trunk');
			assert.ok(commits.branches.includes('trunk'));
			assert.equal(commits.branches.includes('main'), false);

			await page.keyboard.press('Escape');
			const commitMenu = await menuLabels(page, page.locator('tr.commit', { hasText: 'add feature work' }));
			assert.ok(commitMenu.some((l) => l.includes('Rename branch')), `branch commit menu missing rename: ${commitMenu.join(' | ')}`);
			await page.locator('#contextMenu button', { hasText: 'Rename branch' }).click();
			await page.waitForSelector('#dialog:not([hidden])');
			assert.equal(await page.inputValue('#rnName'), 'feature');
		} finally {
			await browser.close();
			if (isoServer?.server) await new Promise((resolve) => isoServer.server.close(resolve));
			if (isolated?.repo) await fs.rm(isolated.repo, { recursive: true, force: true });
		}
	});

	it('reset from the commit menu is not Unknown API route and moves HEAD', async (t) => {
		if (!chromium) {
			t.skip('playwright is not installed');
			return;
		}
		let browser;
		let isolated;
		let isoServer;
		try {
			browser = await chromium.launch({ headless: true });
		} catch (err) {
			t.skip(`chromium unavailable: ${err.message}`);
			return;
		}
		try {
			isolated = await createFixtureRepo();
			isoServer = await listenGitGraph({ repo: isolated.repo, host: '127.0.0.1', port: 0 });
			const page = await graphPage(browser);
			await page.goto(isoServer.url, { waitUntil: 'networkidle' });
			await page.waitForSelector('tr.commit', { timeout: 10000 });
			await page.locator('tr.commit', { hasText: 'add feature work' }).click({ button: 'right' });
			await page.locator('#contextMenu button', { hasText: 'Reset current branch' }).click();
			await page.waitForSelector('#dialog:not([hidden])');
			await page.click('#dialogOk');
			await page.waitForFunction(() => document.getElementById('dialog')?.hidden !== false);
			const banner = await page.locator('#errorBanner').innerText().catch(() => '');
			assert.doesNotMatch(banner, /Unknown API route/i);
			const commits = await (await fetch(new URL('/api/commits', isoServer.url))).json();
			assert.equal(commits.head, isolated.hashes.feature);
			assert.equal(commits.branch, 'main');
		} finally {
			await browser.close();
			if (isoServer?.server) await new Promise((resolve) => isoServer.server.close(resolve));
			if (isolated?.repo) await fs.rm(isolated.repo, { recursive: true, force: true });
		}
	});

	async function menuLabels(page, locator) {
		await locator.click({ button: 'right' });
		await page.waitForSelector('#contextMenu button', { timeout: 5000 });
		return page.locator('#contextMenu button').allTextContents();
	}

	it('toolbar chrome is present and Find opens hits', async (t) => {
		if (!chromium) {
			t.skip('playwright is not installed');
			return;
		}
		let browser;
		try {
			browser = await chromium.launch({ headless: true });
		} catch (err) {
			t.skip(`chromium unavailable: ${err.message}`);
			return;
		}
		const page = await graphPage(browser);
		try {
			await page.goto(listening.url, { waitUntil: 'networkidle' });
			await page.waitForSelector('tr.commit', { timeout: 10000 });
			for (const id of [
				'fetchBtn',
				'findBtn',
				'refreshBtn',
				'themeBtn',
				'branchFilter',
				'showRemotes',
				'showStashes'
			]) {
				assert.equal(await page.locator('#' + id).count(), 1, `missing #${id}`);
			}
			assert.equal(await page.locator('#loadMore').count(), 1);
			assert.equal(await page.locator('#diffDrawer').count(), 1);
			assert.equal(await page.locator('#diffFull').count(), 1);
			await page.click('#findBtn');
			assert.equal(await page.locator('#findBar').isHidden(), false);
			await page.fill('#findInput', 'feature work');
			await page.waitForFunction(() => document.querySelectorAll('tr.commit.find-hit').length > 0);
			assert.ok((await page.locator('tr.commit.find-hit').count()) >= 1);
		} finally {
			await browser.close();
		}
	});

	it('commit, branch, tag, and uncommitted menus list shipped actions', async (t) => {
		if (!chromium) {
			t.skip('playwright is not installed');
			return;
		}
		let browser;
		try {
			browser = await chromium.launch({ headless: true });
		} catch (err) {
			t.skip(`chromium unavailable: ${err.message}`);
			return;
		}
		const page = await graphPage(browser);
		try {
			await page.goto(listening.url, { waitUntil: 'networkidle' });
			await page.waitForSelector('tr.commit', { timeout: 10000 });

			const commitMenu = await menuLabels(page, page.locator('tr.commit', { hasText: 'add feature work' }));
			for (const label of [
				'Add tag',
				'Create branch',
				'Rename branch',
				'Checkout branch',
				'Cherry pick',
				'Revert',
				'Drop commit',
				'Merge into current branch',
				'Reset current branch',
				'Copy commit hash'
			]) {
				assert.ok(commitMenu.some((l) => l.includes(label)), `commit menu missing ${label}: ${commitMenu.join(' | ')}`);
			}

			await page.keyboard.press('Escape');
			const branchMenu = await menuLabels(page, page.locator('.gitRef.head[data-name="feature"]'));
			for (const label of ['Rename branch', 'Delete branch', 'Merge into current branch', 'Copy branch name']) {
				assert.ok(branchMenu.some((l) => l.includes(label)), `branch menu missing ${label}: ${branchMenu.join(' | ')}`);
			}

			await page.keyboard.press('Escape');
			const mergeRow = page.locator('tr.commit', { hasText: 'merge feature into main' });
			await mergeRow.locator('.gitRef.more').click();
			await page.waitForSelector('#refsPopover');
			const tagMenu = await menuLabels(page, page.locator('#refsPopover .gitRef.tag[data-name="v1.0"]'));
			for (const label of ['View details', 'Delete tag', 'Copy tag name']) {
				assert.ok(tagMenu.some((l) => l.includes(label)), `tag menu missing ${label}: ${tagMenu.join(' | ')}`);
			}

			await page.keyboard.press('Escape');
			const unMenu = await menuLabels(page, page.locator('tr.commit', { hasText: 'Uncommitted Changes' }));
			for (const label of ['Stash uncommitted changes', 'Reset uncommitted changes', 'Clean untracked files']) {
				assert.ok(unMenu.some((l) => l.includes(label)), `uncommitted menu missing ${label}: ${unMenu.join(' | ')}`);
			}
		} finally {
			await browser.close();
		}
	});

	it('follows prefers-color-scheme: light and the toolbar toggle switches theme', async (t) => {
		if (!chromium) {
			t.skip('playwright is not installed');
			return;
		}
		let browser;
		try {
			browser = await chromium.launch({ headless: true });
		} catch (err) {
			t.skip(`chromium unavailable: ${err.message}`);
			return;
		}
		const page = await graphPage(browser, 'light');
		try {
			await page.goto(listening.url, { waitUntil: 'networkidle' });
			await page.waitForSelector('tr.commit', { timeout: 10000 });
			const light = await page.evaluate(() => {
				const bg = getComputedStyle(document.body).backgroundColor;
				const m = bg.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
				const sum = m ? Number(m[1]) + Number(m[2]) + Number(m[3]) : 0;
				const fg = getComputedStyle(document.body).color;
				const fm = fg.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
				const fgSum = fm ? Number(fm[1]) + Number(fm[2]) + Number(fm[3]) : 0;
				return {
					theme: document.documentElement.getAttribute('data-theme'),
					bgSum: sum,
					fgSum,
					btn: document.getElementById('themeBtn')?.textContent
				};
			});
			assert.equal(light.theme, 'light');
			assert.ok(light.bgSum > 600, `expected light background, got ${JSON.stringify(light)}`);
			assert.ok(light.fgSum < 400, `expected dark text, got ${JSON.stringify(light)}`);
			assert.equal(light.btn, 'Dark');

			await page.click('#themeBtn');
			const afterDark = await page.evaluate(() => ({
				theme: document.documentElement.getAttribute('data-theme'),
				stored: localStorage.getItem('gitlane-theme'),
				bg: getComputedStyle(document.body).backgroundColor,
				btn: document.getElementById('themeBtn')?.textContent
			}));
			assert.equal(afterDark.theme, 'dark');
			assert.equal(afterDark.stored, 'dark');
			assert.equal(afterDark.btn, 'Light');
			const darkBg = afterDark.bg.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
			const darkSum = darkBg ? Number(darkBg[1]) + Number(darkBg[2]) + Number(darkBg[3]) : 999;
			assert.ok(darkSum < 200, `expected dark background after toggle, got ${afterDark.bg}`);

			await page.click('#themeBtn');
			await page.locator('tr.commit', { hasText: 'add feature work' }).click();
			await page.waitForSelector('#cdvFiles .file-row', { timeout: 8000 });
			await page.locator('#cdvFiles .file-row', { hasText: 'README.md' }).click();
			await page.waitForSelector('.monaco-diff-editor.side-by-side', { timeout: 15000 });
			await page.waitForTimeout(400);
			const monaco = await page.evaluate(() => {
				const theme = document.documentElement.getAttribute('data-theme');
				const line = document.querySelector('.monaco-editor .view-line');
				let textSum = 0;
				if (line) {
					const color = getComputedStyle(line).color;
					const m = color.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
					if (m) textSum = Number(m[1]) + Number(m[2]) + Number(m[3]);
				}
				const host = document.getElementById('monacoHost');
				const hostBg = host ? getComputedStyle(host).backgroundColor : '';
				return { theme, textSum, hostBg };
			});
			assert.equal(monaco.theme, 'light');
			assert.ok(monaco.textSum < 400, `light Monaco text should be dark, got ${JSON.stringify(monaco)}`);
		} finally {
			await browser.close();
		}
	});
	it('switches the whole UI between English and Chinese and remembers the choice', async (t) => {
		if (!chromium) {
			t.skip('playwright is not installed');
			return;
		}
		let browser;
		try {
			browser = await chromium.launch({ headless: true });
		} catch (err) {
			t.skip(`chromium unavailable: ${err.message}`);
			return;
		}
		const page = await graphPage(browser);
		try {
			await page.goto(listening.url, { waitUntil: 'networkidle' });
			await page.waitForSelector('tr.commit', { timeout: 10000 });

			const english = await page.evaluate(() => ({
				lang: document.documentElement.lang,
				headers: [...document.querySelectorAll('#tableHead th')].map((th) => th.textContent.trim()),
				find: document.getElementById('findBtn')?.getAttribute('aria-label'),
				theme: document.getElementById('themeBtn')?.textContent
			}));
			assert.equal(english.lang, 'en');
			assert.deepEqual(english.headers, ['Graph', 'Description', 'Date', 'Author', 'Commit']);
			assert.equal(english.find, 'Find');

			await openSettings(page);
			await page.selectOption('#langSelect', 'zh-CN');
			await page.waitForFunction(() => document.documentElement.lang === 'zh-CN');
			const chinese = await page.evaluate(() => ({
				headers: [...document.querySelectorAll('#tableHead th')].map((th) => th.textContent.trim()),
				find: document.getElementById('findBtn')?.getAttribute('aria-label'),
				refresh: document.getElementById('refreshBtn')?.getAttribute('aria-label'),
				loadMore: document.getElementById('loadMoreBtn')?.textContent,
				stored: localStorage.getItem('gitlane-locale')
			}));
			assert.deepEqual(chinese.headers, ['图', '说明', '日期', '作者', '提交']);
			assert.equal(chinese.find, '查找');
			assert.equal(chinese.refresh, '刷新');
			assert.equal(chinese.loadMore, '加载更多提交');
			assert.equal(chinese.stored, 'zh-CN');
			await closeSettings(page);

			await page.locator('tr.commit', { hasText: 'add feature work' }).click({ button: 'right' });
			const menu = await page.locator('#contextMenu button').allInnerTexts();
			assert.ok(menu.some((l) => l.includes('添加标签')), `commit menu not localized: ${menu.join(' | ')}`);
			await page.keyboard.press('Escape');

			await page.locator('tr.commit', { hasText: 'add feature work' }).click();
			await page.waitForSelector('#cdvFiles .file-row', { timeout: 8000 });
			const panel = await page.evaluate(() => ({
				title: document.querySelector('#cdvSummary h3')?.textContent
			}));
			assert.equal(panel.title, '提交详情');
			await openSettings(page);
			const viewOptions = await page.evaluate(() => ({
				list: document.getElementById('cdvViewList')?.textContent,
				tree: document.getElementById('cdvViewTree')?.textContent
			}));
			assert.equal(viewOptions.list, '列表');
			assert.equal(viewOptions.tree, '树形');
			await closeSettings(page);

			await page.reload({ waitUntil: 'networkidle' });
			await page.waitForSelector('tr.commit', { timeout: 10000 });
			await openSettings(page);
			const afterReload = await page.evaluate(() => ({
				lang: document.documentElement.lang,
				selected: document.getElementById('langSelect')?.value,
				firstHeader: document.querySelector('#tableHead th')?.textContent?.trim()
			}));
			assert.equal(afterReload.lang, 'zh-CN');
			assert.equal(afterReload.selected, 'zh-CN');
			assert.equal(afterReload.firstHeader, '图');

			await page.selectOption('#langSelect', 'en');
			await page.waitForFunction(() => document.documentElement.lang === 'en');
			await closeSettings(page);
			assert.equal(await page.locator('#tableHead th').first().innerText(), 'Graph');
		} finally {
			await browser.close();
		}
	});

	it('shows an empty-state row for a repo with no commits', async (t) => {
		if (!chromium) {
			t.skip('playwright is not installed');
			return;
		}
		let browser;
		let empty;
		let emptyListening;
		try {
			browser = await chromium.launch({ headless: true });
		} catch (err) {
			t.skip(`chromium unavailable: ${err.message}`);
			return;
		}
		try {
			empty = await createEmptyRepo();
			emptyListening = await listenGitGraph({ repo: empty, host: '127.0.0.1', port: 0 });
			const page = await graphPage(browser);
			await page.goto(emptyListening.url, { waitUntil: 'networkidle' });
			await page.waitForSelector('#commitRows td.empty', { timeout: 10000 });
			const state = await page.evaluate(() => ({
				rows: document.querySelectorAll('tr.commit').length,
				empty: document.querySelector('#commitRows td.empty')?.textContent,
				bodyText: document.getElementById('view')?.textContent?.trim()
			}));
			assert.equal(state.rows, 0);
			assert.equal(state.empty, 'No commits to show');
			assert.ok(state.bodyText.includes('No commits to show'), 'empty repo must not render a blank page');
			await openSettings(page);
			await page.selectOption('#langSelect', 'zh-CN');
			await page.waitForFunction(() => document.documentElement.lang === 'zh-CN');
			await closeSettings(page);
			assert.equal(await page.locator('#commitRows td.empty').innerText(), '没有可显示的提交');
			await page.close();
		} finally {
			await browser.close();
			if (emptyListening?.server) await new Promise((resolve) => emptyListening.server.close(resolve));
			if (empty) await fs.rm(empty, { recursive: true, force: true });
		}
	});

	it('keeps the header aligned with the body when the table scrolls horizontally', async (t) => {
		if (!chromium) {
			t.skip('playwright is not installed');
			return;
		}
		let browser;
		try {
			browser = await chromium.launch({ headless: true });
		} catch (err) {
			t.skip(`chromium unavailable: ${err.message}`);
			return;
		}
		try {
			const page = await newPage(browser, { viewport: { width: 600, height: 800 } });
			await page.goto(listening.url, { waitUntil: 'networkidle' });
			await page.waitForSelector('tr.commit', { timeout: 10000 });
			const before = await page.evaluate(() => {
				const view = document.getElementById('view');
				const head = document.querySelector('#tableHead th').getBoundingClientRect();
				const body = document.querySelector('#commitTable th, #commitTable td').getBoundingClientRect();
				return {
					scrollW: view.scrollWidth,
					clientW: view.clientWidth,
					headLeft: head.left,
					bodyLeft: body.left
				};
			});
			assert.ok(before.scrollW > before.clientW, 'narrow window should scroll horizontally');
			const target = Math.min(120, before.scrollW - before.clientW);
			await page.evaluate((left) => {
				document.getElementById('view').scrollLeft = left;
			}, target);
			await page.waitForTimeout(100);
			const after = await page.evaluate(() => {
				const head = document.querySelector('#tableHead th').getBoundingClientRect();
				const body = document.querySelector('#commitTable th, #commitTable td').getBoundingClientRect();
				return { headLeft: head.left, bodyLeft: body.left, scrollLeft: document.getElementById('view').scrollLeft };
			});
			assert.equal(after.scrollLeft, target);
			assert.ok(
				Math.abs(after.headLeft - after.bodyLeft) <= 1,
				`header must follow the body scroll: ${JSON.stringify(after)}`
			);
			await page.close();
		} finally {
			await browser.close();
		}
	});

	it('keeps the inline details panel inside a narrow viewport', async (t) => {
		if (!chromium) {
			t.skip('playwright is not installed');
			return;
		}
		let browser;
		try {
			browser = await chromium.launch({ headless: true });
		} catch (err) {
			t.skip(`chromium unavailable: ${err.message}`);
			return;
		}
		try {
			const page = await newPage(browser, { viewport: { width: 390, height: 800 } });
			await page.goto(listening.url, { waitUntil: 'networkidle' });
			await page.waitForSelector('tr.commit', { timeout: 10000 });
			await page.locator('tr.commit').nth(1).click();
			await page.waitForSelector('#cdvFiles .file-row', { timeout: 8000 });
			await page.evaluate(() => {
				document.getElementById('view').scrollLeft = 200;
			});
			await page.waitForTimeout(150);
			const state = await page.evaluate(() => {
				const sum = document.querySelector('#cdvSummary').getBoundingClientRect();
				const files = document.querySelector('#cdvFiles').getBoundingClientRect();
				return {
					scrollLeft: document.getElementById('view').scrollLeft,
					sumLeft: Math.round(sum.left),
					sumRight: Math.round(sum.right),
					filesLeft: Math.round(files.left),
					filesRight: Math.round(files.right),
					innerW: window.innerWidth,
					docScrollW: document.documentElement.scrollWidth
				};
			});
			assert.ok(state.scrollLeft > 0, 'body must be scrolled horizontally');
			assert.ok(state.sumLeft >= -1 && state.sumRight <= state.innerW + 1, `summary out of view: ${JSON.stringify(state)}`);
			assert.ok(state.filesLeft >= -1 && state.filesRight <= state.innerW + 1, `files out of view: ${JSON.stringify(state)}`);
			assert.ok(state.docScrollW <= state.innerW + 1, `page itself must not scroll horizontally: ${JSON.stringify(state)}`);
			await page.close();
		} finally {
			await browser.close();
		}
	});

	it('folds many refs into a popover without breaking row alignment', async (t) => {
		if (!chromium) {
			t.skip('playwright is not installed');
			return;
		}
		let browser;
		let many;
		let manyListening;
		try {
			browser = await chromium.launch({ headless: true });
		} catch (err) {
			t.skip(`chromium unavailable: ${err.message}`);
			return;
		}
		try {
			many = await createFixtureRepo();
			// Put 12 refs on one commit so the fold pill appears.
			const { execFile } = await import('node:child_process');
			const { promisify } = await import('node:util');
			const run = promisify(execFile);
			const head = (await run('git', ['rev-parse', 'HEAD'], { cwd: many.repo, encoding: 'utf8' })).stdout.trim();
			for (let i = 0; i < 8; i++) await run('git', ['branch', `extra-${i}`, head], { cwd: many.repo });
			for (let i = 0; i < 4; i++) await run('git', ['tag', `rel-${i}`, head], { cwd: many.repo });

			manyListening = await listenGitGraph({ repo: many.repo, host: '127.0.0.1', port: 0 });
			const page = await newPage(browser, { viewport: { width: 900, height: 700 } });
			await page.goto(manyListening.url, { waitUntil: 'networkidle' });
			await page.waitForSelector('tr.commit .gitRef.more', { timeout: 10000 });
			const folded = await page.evaluate(() => {
				const row = document.querySelector('tr.commit .gitRef.more').closest('tr.commit');
				return {
					rowH: Math.round(row.getBoundingClientRect().height),
					pills: row.querySelectorAll('.gitRef').length,
					more: row.querySelector('.gitRef.more')?.textContent,
					hidden: row.querySelector('.gitRef.more')?.getAttribute('title')?.split('\n').length
				};
			});
			assert.ok(folded.pills <= 4, `folded row should show few pills, got ${folded.pills}`);
			assert.match(folded.more, /^\+\d+$/);
			assert.ok(folded.hidden >= 9);

			await page.locator('tr.commit .gitRef.more').click();
			await page.waitForSelector('#refsPopover', { timeout: 10000 });
			const expanded = await page.evaluate(() => {
				const row = document.querySelector('tr.commit .gitRef.more').closest('tr.commit');
				const pop = document.getElementById('refsPopover');
				const rb = row.getBoundingClientRect();
				const table = document.getElementById('commitTable').getBoundingClientRect();
				const circles = [...document.querySelectorAll('#commitGraph circle')];
				const cy = Math.min(
					...circles.map((c) => Math.abs(Number(c.getAttribute('cy')) - (rb.top + rb.height / 2 - table.top)))
				);
				return {
					rowH: Math.round(rb.height),
					rowPills: row.querySelectorAll('.gitRef').length,
					popItems: pop.querySelectorAll('.gitRef').length,
					popGroups: [...pop.querySelectorAll('.refsPopoverTitle')].map((el) => el.textContent),
					nearestCircle: Math.round(cy * 10) / 10
				};
			});
			assert.equal(expanded.rowPills, folded.pills, 'opening the refs popover must not change the row');
			assert.ok(expanded.popItems >= 13, `popover should show every ref, got ${expanded.popItems}`);
			assert.ok(expanded.popGroups.length >= 2, 'popover should group refs');
			assert.equal(expanded.rowH, folded.rowH, 'opening the refs popover must not change the row height');
			assert.ok(expanded.nearestCircle <= 2, `graph circle must stay aligned: ${JSON.stringify(expanded)}`);
			await page.keyboard.press('Escape');
			assert.equal(await page.evaluate(() => Boolean(document.getElementById('refsPopover'))), false);
			await page.close();
		} finally {
			await browser.close();
			if (manyListening?.server) await new Promise((resolve) => manyListening.server.close(resolve));
			if (many?.repo) await fs.rm(many.repo, { recursive: true, force: true });
		}
	});
	it('renders cleanly in a narrow Alma sidebar embed (420x800)', async (t) => {
		if (!chromium) {
			t.skip('playwright is not installed');
			return;
		}
		let browser;
		try {
			browser = await chromium.launch({ headless: true });
		} catch (err) {
			t.skip(`chromium unavailable: ${err.message}`);
			return;
		}
		const errors = [];
		try {
			const page = await newPage(browser, { viewport: { width: 420, height: 800 }, colorScheme: 'dark' });
			page.on('pageerror', (err) => errors.push(err.message));
			await page.goto(`${listening.url}?embed=alma&theme=dark`, { waitUntil: 'networkidle' });
			await page.waitForSelector('tr.commit', { timeout: 10000 });

			const state = await page.evaluate(() => {
				const visible = (selector) =>
					[...document.querySelectorAll(selector)].filter((el) => el.getClientRects().length > 0).length;
				const toolbar = document.getElementById('toolbar');
				const view = document.getElementById('view');
				const row = document.querySelector('tr.commit');
				return {
					embed: document.documentElement.getAttribute('data-embed'),
					theme: document.documentElement.getAttribute('data-theme'),
					innerW: window.innerWidth,
					docScrollW: document.documentElement.scrollWidth,
					bodyScrollW: document.body.scrollWidth,
					toolbarScrollW: toolbar.scrollWidth,
					toolbarClientW: toolbar.clientWidth,
					viewScrollW: view.scrollWidth,
					viewClientW: view.clientWidth,
					rowH: Math.round(row.getBoundingClientRect().height),
					circles: document.querySelectorAll('#commitGraph circle').length,
					lines: document.querySelectorAll('#commitGraph path.line').length,
					subject: row.querySelector('.description .text')?.textContent?.trim(),
					dateCells: visible('td.date-col'),
					authorCells: visible('td.author-col'),
					hashCells: visible('td.hash-col'),
					buttons: [...toolbar.querySelectorAll('button')].map((button) => ({
						id: button.id,
						visible: button.getClientRects().length > 0,
						right: Math.round(button.getBoundingClientRect().right)
					}))
				};
			});

			assert.equal(state.embed, 'alma', '?embed=alma must mark the document');
			assert.equal(state.theme, 'dark', '?theme=dark must win over the system preference');
			assert.ok(state.docScrollW <= state.innerW + 1, `page must not scroll horizontally: ${JSON.stringify(state)}`);
			assert.ok(state.bodyScrollW <= state.innerW + 1, `body must not scroll horizontally: ${JSON.stringify(state)}`);
			assert.ok(
				state.toolbarScrollW <= state.toolbarClientW + 1,
				`toolbar must wrap instead of clipping: ${JSON.stringify(state)}`
			);
			assert.ok(
				state.viewScrollW <= state.viewClientW + 1,
				`the graph table must fit the sidebar: ${JSON.stringify(state)}`
			);
			assert.ok(
				state.buttons.every((button) => button.right <= state.innerW + 1),
				`toolbar buttons must stay inside the viewport: ${JSON.stringify(state.buttons)}`
			);
			const ids = state.buttons.map((button) => button.id);
			for (const id of ['findBtn', 'refreshBtn', 'themeBtn']) {
				assert.ok(ids.includes(id), `${id} must stay reachable in the sidebar`);
			}
			assert.ok(state.circles > 0, 'lane graph must render circles');
			assert.ok(state.lines > 0, 'lane graph must render connecting lines');
			assert.equal(state.rowH, 24, 'rows must keep their compact height');
			assert.ok(state.subject && state.subject.length > 0, 'the commit subject must stay visible');
			assert.equal(state.dateCells, 0, 'date column is hidden in a narrow sidebar');
			assert.equal(state.authorCells, 0, 'author column is hidden in a narrow sidebar');
			assert.equal(state.hashCells, 0, 'hash column is hidden in a narrow sidebar');

			// Inline details must stay inside the narrow viewport too.
			await page.locator('tr.commit').nth(1).locator('.description .text').click();
			await page.waitForSelector('#cdvFiles .file-row', { timeout: 8000 });
			const details = await page.evaluate(() => {
				const summary = document.querySelector('#cdvSummary').getBoundingClientRect();
				const files = document.querySelector('#cdvFiles').getBoundingClientRect();
				return {
					innerW: window.innerWidth,
					sumLeft: Math.round(summary.left),
					sumRight: Math.round(summary.right),
					filesLeft: Math.round(files.left),
					filesRight: Math.round(files.right),
					docScrollW: document.documentElement.scrollWidth
				};
			});
			assert.ok(details.sumLeft >= -1 && details.sumRight <= details.innerW + 1, `summary out of view: ${JSON.stringify(details)}`);
			assert.ok(details.filesLeft >= -1 && details.filesRight <= details.innerW + 1, `files out of view: ${JSON.stringify(details)}`);
			assert.ok(details.docScrollW <= details.innerW + 1, `details must not widen the page: ${JSON.stringify(details)}`);

			// ?theme= overrides the initial theme, and the toolbar toggle still works.
			await page.goto(`${listening.url}?embed=alma&theme=light`, { waitUntil: 'networkidle' });
			await page.waitForSelector('tr.commit', { timeout: 10000 });
			assert.equal(await page.evaluate(() => document.documentElement.getAttribute('data-theme')), 'light');
			await page.click('#themeBtn');
			assert.equal(await page.evaluate(() => document.documentElement.getAttribute('data-theme')), 'dark');
			await page.click('#themeBtn');
			assert.equal(await page.evaluate(() => document.documentElement.getAttribute('data-theme')), 'light');

			assert.deepEqual(errors, [], `no page errors expected: ${errors.join('; ')}`);
			await page.close();
		} finally {
			await browser.close();
		}
	});
});
