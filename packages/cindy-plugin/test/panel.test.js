import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';
import { chromium } from 'playwright';
import { root } from './helpers.js';

const require = createRequire(import.meta.url);
const graph = require('../node/graph.cjs');

const UI_ROOT = path.join(root, 'ui');
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.ttf': 'font/ttf',
  '.svg': 'image/svg+xml',
  '.map': 'application/json; charset=utf-8'
};

function buildState(repoName = 'demo') {
  const log = [
    { hash: 'b'.repeat(40), parents: ['a'.repeat(40)], author: 'Cindy', email: 'cindy@example.com', date: 1700000000, message: 'second commit' },
    { hash: 'a'.repeat(40), parents: [], author: 'Cindy', email: 'cindy@example.com', date: 1699990000, message: 'initial commit' }
  ];
  const uncommitted = graph.uncommittedCommit('b'.repeat(40), 1, 1700000100);
  const refs = {
    head: 'b'.repeat(40),
    heads: [{ hash: 'b'.repeat(40), name: 'main' }],
    tags: [{ hash: 'a'.repeat(40), name: 'v1', annotated: true }],
    remotes: [{ hash: 'b'.repeat(40), name: 'origin/main' }]
  };
  const { commits, layout } = graph.assembleCommitGraph(log, [], uncommitted, refs, true, true);
  return {
    repo: `/tmp/${repoName}`,
    head: refs.head,
    branch: 'main',
    detached: false,
    maxCommits: 300,
    moreCommitsAvailable: false,
    branches: ['main', 'feature'],
    remotes: ['origin'],
    commits,
    layout
  };
}

function buildEmptyState(repoName = 'empty') {
  return {
    repo: `/tmp/${repoName}`,
    head: null,
    branch: 'main',
    detached: false,
    uncommitted: 0,
    maxCommits: 300,
    moreCommitsAvailable: false,
    branches: [],
    remotes: [],
    commits: [],
    layout: graph.emptyLayout()
  };
}

const details = {
  hash: 'b'.repeat(40),
  parents: ['a'.repeat(40)],
  author: 'Cindy',
  email: 'cindy@example.com',
  date: 1700000000,
  committer: 'Cindy',
  committerEmail: 'cindy@example.com',
  committerDate: 1700000000,
  body: 'second commit\n\nwith a body',
  fileChanges: [
    { oldFilePath: 'README.md', newFilePath: 'README.md', type: 'M', additions: 2, deletions: 1 },
    { oldFilePath: 'notes.txt', newFilePath: 'notes.txt', type: 'U', additions: null, deletions: null }
  ],
  fromHash: 'a'.repeat(40),
  toHash: 'b'.repeat(40)
};

function mockPanelRuntimeScript(locale, config = {}) {
  const succeeds = config.successState || buildState('demo');
  return `
    (function () {
      const config = ${JSON.stringify(config)};
      const locale = ${JSON.stringify(locale)};
      const demoState = ${JSON.stringify(succeeds)};
      const details = ${JSON.stringify(details)};
      const listeners = new Set();
      let failNext = Boolean(config.failFirst);
      let failAll = Boolean(config.failAll);
      let emptyMode = Boolean(config.empty);
      let workspace = localStorage.getItem('test-workspace') || 'one';
      const stateForWorkspace = (name) => {
        const copy = JSON.parse(JSON.stringify(demoState));
        copy.repo = '/tmp/demo-' + name;
        return copy;
      };
      const log = [];
      window.__requestLog = log;
      const NL = String.fromCharCode(10);
      const makeDiffContent = (changedLine) => Array.from({ length: 80 }, (_, i) => i === 39 ? changedLine : 'same line ' + (i + 1)).join(NL) + NL;
      class MockBC {
        constructor(name) { this.name = name; }
        addEventListener(type, cb) { if (type === 'message') listeners.add(cb); }
        removeEventListener(type, cb) { if (type === 'message') listeners.delete(cb); }
        postMessage(data) {
          if (!data || data.type !== 'panel-request') return;
          log.push({ reqId: data.reqId, action: data.action, path: data.path, sessionId: data.sessionId, at: Date.now() });
          const respond = (payload, delay) => {
            const send = () => {
              for (const cb of [...listeners]) cb({ data: { type: 'panel-response', reqId: data.reqId, ...payload } });
            };
            if (delay) setTimeout(send, delay);
            else send();
          };
          const fail = (message) => respond({ ok: false, code: 'NO_WORKSPACE', message });
          if (data.action !== 'api') {
            respond({ ok: false, code: 'UNKNOWN_ACTION', message: 'unknown action' });
            return;
          }
          const url = new URL(data.path || '/api/commits', 'http://panel.local');
          if (url.pathname === '/api/commits') {
            if (config.delayMs) {
              respond({ ok: true, data: stateForWorkspace(workspace) }, config.delayMs);
              return;
            }
            if (failAll) return fail(locale === 'en' ? 'No active workspace detected.' : '未检测到当前工作区。');
            if (failNext) {
              failNext = false;
              return fail(locale === 'en' ? 'No active workspace detected.' : '未检测到当前工作区。');
            }
            if (emptyMode) {
              respond({ ok: true, data: ${JSON.stringify(buildEmptyState())} });
              return;
            }
            respond({ ok: true, data: stateForWorkspace(workspace) });
            return;
          }
          if (url.pathname === '/api/details') {
            respond({ ok: true, data: details });
            return;
          }
          if (url.pathname === '/api/compare') {
            respond({ ok: true, data: { fromHash: details.fromHash, toHash: details.toHash, fileChanges: details.fileChanges } });
            return;
          }
          if (url.pathname === '/api/diff') {
            respond({
              ok: true,
              data: {
                left: { rev: 'a'.repeat(40), path: 'README.md', content: makeDiffContent('old line') },
                right: { rev: 'b'.repeat(40), path: 'README.md', content: makeDiffContent('new line') },
                status: 'M'
              }
            });
            return;
          }
          if (url.pathname === '/api/file') {
            respond({ ok: true, data: { rev: 'b'.repeat(40), path: 'README.md', content: 'file body' } });
            return;
          }
          if (url.pathname === '/api/action') {
            respond({ ok: true, data: { repo: stateForWorkspace(workspace).repo, head: details.toHash, branch: 'main', detached: false, uncommitted: 1 } });
            return;
          }
          respond({ ok: false, code: 'NOT_FOUND', message: 'unknown route' });
        }
      }
      window.BroadcastChannel = MockBC;
      window.__postPanelMessage = function (payload) {
        for (const cb of [...listeners]) cb({ data: payload });
      };
      window.__setWorkspace = function (name) {
        workspace = name;
        localStorage.setItem('test-workspace', name);
      };
      window.__setEmpty = function (value) { emptyMode = value; };
      window.__setFailAll = function (value) { failAll = value; };
      window.__postWorkspaceChanged = function () {
        window.__postPanelMessage({ type: 'workspace-changed' });
      };
    })();
  `;
}

function hostThemeStyle(scheme, includeColorScheme = true) {
  const colorScheme = includeColorScheme ? `color-scheme: ${scheme}; ` : '';
  if (scheme === 'light') {
    return `:root { ${colorScheme}--panel-bg: rgb(250, 250, 248); --surface: rgb(242, 242, 238); --text-primary: rgb(26, 26, 26); --text-secondary: rgb(110, 110, 105); --border-default: rgba(0, 0, 0, 0.16); --accent-soft: rgba(0, 0, 0, 0.08); --accent-cta-bg: rgb(0, 122, 204); }`;
  }
  return `:root { ${colorScheme}--panel-bg: rgb(12, 14, 16); --surface: rgb(22, 24, 26); --text-primary: rgb(230, 232, 235); --text-secondary: rgb(150, 155, 162); --border-default: rgba(255, 255, 255, 0.18); --accent-soft: rgba(90, 160, 255, 0.18); --accent-cta-bg: rgb(40, 100, 180); }`;
}

function injectHostTheme(html, scheme, includeColorScheme = true) {
  return html.replace('</head>', `<style id="cindy-host-theme">${hostThemeStyle(scheme, includeColorScheme)}</style>\n</head>`);
}

describe('Cindy task view embeds the original Gitlane UI', () => {
  let server;
  let browser;
  let baseUrl;
  let contextLocale = 'zh-CN';

  before(async () => {
    server = http.createServer(async (req, res) => {
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      if (url.pathname === '/app-context') {
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: true, context: { locale: contextLocale, uiLocale: contextLocale } }));
        return;
      }
      if (url.pathname === '/wake') {
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ state: 'running' }));
        return;
      }
      let relative = null;
      if (url.pathname === '/' || url.pathname === '/ui/index.html') relative = 'index.html';
      else if (url.pathname.startsWith('/ui/')) relative = url.pathname.slice(4);
      if (!relative) {
        res.writeHead(404, { 'Content-Type': 'text/plain' });
        res.end('not found');
        return;
      }
      const file = path.resolve(UI_ROOT, relative);
      if (!file.startsWith(UI_ROOT + path.sep)) {
        res.writeHead(404, { 'Content-Type': 'text/plain' });
        res.end('not found');
        return;
      }
      try {
        let body = await fs.readFile(file);
        if (relative === 'index.html') {
          const scheme = url.searchParams.get('scheme') === 'light' ? 'light' : 'dark';
          const includeColorScheme = url.searchParams.get('noColorScheme') !== '1';
          body = injectHostTheme(body.toString('utf8'), scheme, includeColorScheme);
        }
        res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
        res.end(body);
      } catch {
        res.writeHead(404, { 'Content-Type': 'text/plain' });
        res.end('not found');
      }
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    baseUrl = `http://127.0.0.1:${server.address().port}`;
    browser = await chromium.launch({ headless: true });
  });

  after(async () => {
    if (browser) await browser.close();
    if (server) await new Promise((resolve) => { server.closeAllConnections?.(); server.close(resolve); });
  });

  async function openPanel(page, locale, config, query = '?scheme=dark') {
    const context = await browser.newContext({ viewport: { width: 360, height: 720 } });
    const panel = await context.newPage();
    const errors = [];
    panel.on('pageerror', (error) => errors.push(String(error)));
    panel.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });
    await panel.addInitScript(mockPanelRuntimeScript(locale, config));
    await panel.goto(baseUrl + '/' + query);
    return { context, panel, errors };
  }

  it('renders the original graph, uses Cindy theme variables, and opens details plus Monaco diff', async () => {
    const { context, panel: page, errors } = await openPanel(null, 'zh-CN', {});
    try {
      await page.waitForSelector('tr.commit', { timeout: 10000 });
      assert.equal(await page.evaluate(() => document.documentElement.getAttribute('data-embed')), 'cindy');
      assert.equal(await page.evaluate(() => document.documentElement.getAttribute('data-theme')), 'dark');
      assert.equal(await page.locator('#repoLabel').textContent(), '/tmp/demo-one');
      assert.equal(await page.locator('#branchLabel').textContent(), 'main');
      assert.equal(await page.locator('tr.commit').count(), 3);
      assert.ok(await page.locator('#commitGraph circle').count() >= 2);
      assert.ok(await page.locator('tr.commit .gitRef').count() >= 2);
      assert.equal(await page.locator('#themeBtn').isHidden(), true);
      assert.equal(await page.locator('#findBtn svg').count(), 1);
      assert.equal((await page.locator('#findBtn').textContent()).trim(), '');
      assert.equal(await page.locator('#findBtn').getAttribute('data-tooltip'), '查找（Ctrl/Cmd+F）');
      await page.locator('#refreshBtn').hover();
      await page.waitForTimeout(180);
      const tooltip = await page.locator('#refreshBtn').evaluate((el) => {
        const style = getComputedStyle(el, '::after');
        return { content: style.content, opacity: style.opacity };
      });
      assert.match(tooltip.content, /刷新/);
      assert.equal(tooltip.opacity, '1');
      assert.equal(await page.locator('#pick-btn').count(), 0);
      assert.equal(await page.locator('#path-input').count(), 0);
      assert.equal(await page.locator('#empty-pick').count(), 0);

      const colours = await page.evaluate(() => ({
        bodyBg: getComputedStyle(document.body).backgroundColor,
        bodyColor: getComputedStyle(document.body).color,
        toolbarBg: getComputedStyle(document.getElementById('toolbar')).backgroundColor
      }));
      assert.equal(colours.bodyBg, 'rgb(12, 14, 16)');
      assert.equal(colours.bodyColor, 'rgb(230, 232, 235)');
      assert.equal(colours.toolbarBg, 'rgb(22, 24, 26)');

      await page.locator('#findBtn').click();
      await page.waitForSelector('#findBar:not([hidden])');
      await page.locator('#findInput').fill('initial');
      await page.waitForFunction(() => document.querySelectorAll('tr.commit.find-hit').length > 0);
      assert.ok(await page.locator('tr.commit.find-hit').count() >= 1);
      await page.locator('#findInput').fill('');

      await page.locator('tr.commit', { hasText: 'second commit' }).click();
      await page.waitForSelector('#cdvRow #cdvFiles .file-row', { timeout: 8000 });
      assert.match(await page.locator('#cdvSummary').innerText(), /second commit/);
      assert.equal(await page.locator('#cdvFiles .file-row').count(), 2);
      await page.locator('#cdvFiles .file-row', { hasText: 'README.md' }).click();
      await page.waitForSelector('#diffOverlay:not([hidden])');
      await page.waitForSelector('#monacoHost .monaco-diff-editor.side-by-side', { timeout: 20000 });
      assert.equal(await page.locator('#diffLayout').isVisible(), true);
      assert.equal(await page.locator('#diffLayout').textContent(), '分栏');
      assert.equal(await page.locator('#diffLayout').getAttribute('aria-pressed'), 'true');
      await page.waitForSelector('.diff-hidden-lines-widget', { timeout: 8000 });
      const hiddenBefore = await page.locator('.diff-hidden-lines-widget').allInnerTexts();
      assert.ok(hiddenBefore.length >= 2, `expected collapsed unchanged regions, got ${JSON.stringify(hiddenBefore)}`);
      assert.ok(hiddenBefore.every((text) => /hidden lines|隐藏/.test(text)), `unexpected collapsed labels: ${JSON.stringify(hiddenBefore)}`);
      await page.locator('.diff-hidden-lines a').first().click();
      await page.waitForFunction((count) => document.querySelectorAll('.diff-hidden-lines-widget').length < count, hiddenBefore.length);
      const hiddenAfter = await page.locator('.diff-hidden-lines-widget').allInnerTexts();
      assert.ok(hiddenAfter.length < hiddenBefore.length, 'clicking a collapsed unchanged region should reveal lines');
      const visibleAfterExpand = await page.locator('.monaco-editor .view-lines').first().innerText();
      assert.ok(visibleAfterExpand.replace(/\u00a0/g, ' ').startsWith('same line 1\n'), `top hidden region should reveal line 1, got ${JSON.stringify(visibleAfterExpand.slice(0, 80))}`);
      const models = await page.evaluate(() => (window.monaco?.editor?.getModels?.() || []).map((model) => model.getValue()));
      assert.ok(models.some((text) => text.includes('old line')));
      assert.ok(models.some((text) => text.includes('new line')));
      await page.locator('#diffLayout').click();
      await page.waitForFunction(() => !document.querySelector('.monaco-diff-editor.side-by-side'));
      assert.equal(await page.locator('#diffLayout').getAttribute('aria-pressed'), 'false');
      await page.locator('#diffLayout').click();
      await page.waitForSelector('#monacoHost .monaco-diff-editor.side-by-side', { timeout: 8000 });
      assert.equal(await page.locator('#diffLayout').getAttribute('aria-pressed'), 'true');
      await page.locator('#diffClose').click();
      await page.waitForFunction(() => document.getElementById('diffOverlay').hidden);
      assert.deepEqual(errors, []);
    } finally {
      await context.close();
    }
  });

  it('follows Cindy light theme and English locale', async () => {
    contextLocale = 'en';
    const { context, panel: page, errors } = await openPanel(null, 'en', {}, '?scheme=light&noColorScheme=1');
    try {
      await page.waitForSelector('tr.commit', { timeout: 10000 });
      assert.equal(await page.evaluate(() => document.documentElement.getAttribute('data-theme')), 'light');
      assert.equal(await page.locator('#refreshBtn').getAttribute('aria-label'), 'Refresh');
      assert.equal(await page.locator('#refreshBtn').getAttribute('data-tooltip'), 'Refresh (Ctrl/Cmd+R)');
      assert.match(await page.locator('#toolbar').innerText(), /Branches/);
      const colours = await page.evaluate(() => ({
        bodyBg: getComputedStyle(document.body).backgroundColor,
        bodyColor: getComputedStyle(document.body).color,
        toolbarBg: getComputedStyle(document.getElementById('toolbar')).backgroundColor,
        locale: localStorage.getItem('gitlane-locale')
      }));
      assert.equal(colours.bodyBg, 'rgb(250, 250, 248)');
      assert.equal(colours.bodyColor, 'rgb(26, 26, 26)');
      assert.equal(colours.toolbarBg, 'rgb(242, 242, 238)');
      assert.equal(colours.locale, 'en');
      await page.locator('tr.commit').nth(1).hover();
      const hoverColor = await page.locator('tr.commit').nth(1).evaluate((el) => getComputedStyle(el).backgroundColor);
      const alphaMatch = /(?:\/|rgba\([^)]*,)\s*([\d.]+)\)?\s*\)?$/.exec(hoverColor);
      const alpha = alphaMatch ? Number(alphaMatch[1]) : 1;
      assert.ok(alpha > 0 && alpha < 0.2, `light-theme hover must stay a subtle translucent tint, got ${hoverColor}`);
      assert.ok(!/^rgb\(0, 0, 0\)$/.test(hoverColor), `light-theme hover must not be opaque black, got ${hoverColor}`);
      await page.locator('tr.commit', { hasText: 'second commit' }).click();
      await page.waitForSelector('#cdvFiles .file-row', { timeout: 8000 });
      await page.locator('#cdvFiles .file-row', { hasText: 'README.md' }).click();
      await page.waitForSelector('#monacoHost .monaco-diff-editor', { timeout: 20000 });
      const monacoState = await page.evaluate(() => {
        const editor = document.querySelector('.monaco-editor');
        const backgroundEl = document.querySelector('.monaco-editor .monaco-editor-background') || editor;
        const color = backgroundEl ? getComputedStyle(backgroundEl).backgroundColor : '';
        const channels = (color.match(/[\d.]+/g) || []).slice(0, 3).map(Number);
        const luminance = channels.length === 3 ? (0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2]) / 255 : -1;
        return { className: editor ? editor.className : '', background: color, luminance };
      });
      assert.equal(monacoState.background, 'rgb(250, 250, 248)');
      assert.ok(monacoState.luminance > 0.7, `light-theme Monaco editor must use a light background, got ${JSON.stringify(monacoState)}`);
      assert.ok(!String(monacoState.className).includes('vs-dark'), `light-theme Monaco must not use a dark theme, got ${JSON.stringify(monacoState)}`);
      assert.deepEqual(errors, []);
    } finally {
      await context.close();
      contextLocale = 'zh-CN';
    }
  });

  it('shows the original empty state and retries after an error with the refresh button', async () => {
    const fail = await openPanel(null, 'zh-CN', { failFirst: true });
    try {
      const page = fail.panel;
      await page.waitForSelector('#errorBanner:not([hidden])', { timeout: 10000 });
      assert.match(await page.locator('#errorBanner').textContent(), /未检测到当前工作区/);
      assert.match(await page.locator('#commitRows .empty').textContent(), /未检测到当前工作区/);
      await page.locator('#refreshBtn').click();
      await page.waitForSelector('tr.commit', { timeout: 10000 });
      assert.equal(await page.locator('#errorBanner').isHidden(), true);
      assert.equal(await page.locator('tr.commit').count(), 3);
      assert.deepEqual(fail.errors, []);
    } finally {
      await fail.context.close();
    }

    const empty = await openPanel(null, 'zh-CN', { empty: true });
    try {
      const page = empty.panel;
      await page.waitForSelector('#commitRows .empty', { timeout: 10000 });
      assert.match(await page.locator('#commitRows .empty').textContent(), /没有可显示的提交/);
      assert.equal(await page.locator('tr.commit').count(), 0);
      assert.equal(await page.locator('#refreshBtn').isVisible(), true);
      assert.deepEqual(empty.errors, []);
    } finally {
      await empty.context.close();
    }
  });

  it('reloads when the plugin switches workspace and when the host language changes', async () => {
    const { context, panel: page, errors } = await openPanel(null, 'zh-CN', {});
    try {
      await page.waitForSelector('tr.commit', { timeout: 10000 });
      assert.equal(await page.locator('#repoLabel').textContent(), '/tmp/demo-one');
      await Promise.all([
        page.waitForNavigation({ waitUntil: 'domcontentloaded' }),
        page.evaluate(() => {
          window.__setWorkspace('two');
          window.__postWorkspaceChanged();
        })
      ]);
      await page.waitForSelector('tr.commit', { timeout: 10000 });
      assert.equal(await page.locator('#repoLabel').textContent(), '/tmp/demo-two');

      await Promise.all([
        page.waitForNavigation({ waitUntil: 'domcontentloaded' }),
        page.evaluate(() => {
          window.__postPanelMessage({ type: 'host-context-changed', context: { locale: 'en', uiLocale: 'en' } });
        })
      ]);
      await page.waitForSelector('tr.commit', { timeout: 10000 });
      assert.equal(await page.locator('#refreshBtn').getAttribute('aria-label'), 'Refresh');
      assert.equal(await page.locator('#refreshBtn').getAttribute('data-tooltip'), 'Refresh (Ctrl/Cmd+R)');
      assert.equal(await page.evaluate(() => localStorage.getItem('gitlane-locale')), 'en');
      assert.deepEqual(errors, []);
    } finally {
      await context.close();
    }
  });

  it('forwards the task view session id and ignores workspace changes for other tasks', async () => {
    const { context, panel: page, errors } = await openPanel(null, 'zh-CN', {}, '?scheme=dark&session=task-one');
    try {
      await page.waitForSelector('tr.commit', { timeout: 10000 });
      const log = await page.evaluate(() => window.__requestLog.filter((entry) => entry.path && entry.path.startsWith('/api/commits')));
      assert.ok(log.length >= 1);
      assert.ok(log.every((entry) => entry.sessionId === 'task-one'));
      await page.evaluate(() => {
        window.__marker = 'kept';
        window.__postPanelMessage({ type: 'workspace-changed', sessionId: 'task-two' });
      });
      await page.waitForTimeout(150);
      assert.equal(await page.evaluate(() => window.__marker), 'kept');
      await Promise.all([
        page.waitForNavigation({ waitUntil: 'domcontentloaded' }),
        page.evaluate(() => {
          window.__postPanelMessage({ type: 'workspace-changed', sessionId: 'task-one' });
        })
      ]);
      await page.waitForSelector('tr.commit', { timeout: 10000 });
      assert.deepEqual(errors, []);
    } finally {
      await context.close();
    }
  });

  it('updates the theme when Cindy switches light/dark while the panel stays open', async () => {
    const { context, panel: page, errors } = await openPanel(null, 'zh-CN', {});
    try {
      await page.waitForSelector('tr.commit', { timeout: 10000 });
      assert.equal(await page.evaluate(() => document.documentElement.getAttribute('data-theme')), 'dark');
      await page.evaluate(() => {
        const style = document.getElementById('cindy-host-theme');
        if (!style) throw new Error('host theme style missing');
        style.textContent = ':root { --panel-bg: rgb(250, 250, 248); --surface: rgb(242, 242, 238); --text-primary: rgb(26, 26, 26); --text-secondary: rgb(110, 110, 105); --border-default: rgba(0, 0, 0, 0.16); }';
      });
      await page.waitForFunction(() => document.documentElement.getAttribute('data-theme') === 'light');
      const bodyBg = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
      assert.equal(bodyBg, 'rgb(250, 250, 248)');
      assert.deepEqual(errors, []);
    } finally {
      await context.close();
    }
  });

  it('resizes the graph column by dragging and persists the width', async () => {
    const { context, panel: page, errors } = await openPanel(null, 'zh-CN', {});
    try {
      await page.waitForSelector('tr.commit', { timeout: 10000 });
      const readWidths = () => page.evaluate(() => ({
        header: Math.round(document.querySelector('#tableHead th').getBoundingClientRect().width),
        cell: Math.round(document.querySelector('tr.commit td').getBoundingClientRect().width)
      }));
      const before = await readWidths();
      assert.equal(before.header, 88);
      const handle = page.locator('.graph-resizer');
      assert.equal(await handle.isVisible(), true);
      assert.equal(await handle.getAttribute('aria-label'), '拖动调整图列宽度，双击恢复默认');
      const box = await handle.boundingBox();
      assert.ok(box, 'resizer should have a bounding box');
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.down();
      await page.mouse.move(box.x + box.width / 2 + 60, box.y + box.height / 2, { steps: 6 });
      await page.mouse.up();
      const after = await readWidths();
      assert.ok(after.header >= before.header + 56, `graph column should grow, got ${JSON.stringify({ before, after })}`);
      assert.equal(after.cell, after.header);
      assert.equal(await page.evaluate(() => Number(localStorage.getItem('gitlane.graphWidth'))), after.header);

      await handle.dblclick();
      const reset = await readWidths();
      assert.equal(reset.header, 88);
      assert.equal(await page.evaluate(() => localStorage.getItem('gitlane.graphWidth')), null);
      assert.deepEqual(errors, []);
    } finally {
      await context.close();
    }
  });

  it('retries requests with the same reqId until the plugin wakes and responds', async () => {
    const { context, panel: page, errors } = await openPanel(null, 'zh-CN', { delayMs: 700 });
    try {
      await page.waitForSelector('tr.commit', { timeout: 10000 });
      const log = await page.evaluate(() => window.__requestLog.filter((entry) => entry.path && entry.path.startsWith('/api/commits')));
      assert.ok(log.length >= 2, `expected retries, got ${log.length}`);
      assert.equal(new Set(log.map((entry) => entry.reqId)).size, 1);
      assert.deepEqual(errors, []);
    } finally {
      await context.close();
    }
  });
});
