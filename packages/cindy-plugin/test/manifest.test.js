import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { root } from './helpers.js';

const readJson = async (relative) => JSON.parse(await fs.readFile(path.join(root, relative), 'utf8'));
const readText = async (relative) => fs.readFile(path.join(root, relative), 'utf8');

async function exists(relative) {
  try {
    await fs.access(path.join(root, relative));
    return true;
  } catch {
    return false;
  }
}

describe('Cindy plugin manifest and assets', () => {
  it('declares a schema v3 task sidebar view with a bundled Node worker', async () => {
    const manifest = await readJson('ghost.json');
    assert.equal(manifest.schemaVersion, 3);
    assert.match(manifest.id, /^[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?$/);
    assert.match(manifest.minCindyVersion, /^\d+\.\d+\.\d+$/);
    assert.equal(manifest.entry, 'main.js');
    assert.equal(manifest.command, undefined);
    assert.equal(manifest.panel.html, manifest.taskView.html);
    assert.equal(manifest.panel.position, 'right');
    assert.equal(manifest.taskView.html, 'ui/index.html');
    assert.equal(typeof manifest.taskView.title, 'string');
    assert.equal(manifest.taskView.remote, undefined);
    assert.equal(manifest.node.entry, 'node/worker.cjs');
    assert.equal(manifest.node.protocol, 'json-rpc-stdio');
    assert.equal(manifest.node.lifecycle, 'on-demand');
    assert.equal(manifest.sessionContext, true);
    assert.equal(manifest.pick, undefined);
    assert.deepEqual(manifest.subscribe.topics, ['session']);
    assert.deepEqual(manifest.agent.hostTools, ['history']);
    assert.equal(manifest.network, undefined);
    assert.equal(manifest.fs, undefined);
    assert.equal(manifest.settingsHtml, undefined);
    assert.deepEqual(manifest.tools.map((tool) => tool.name), ['gitlane_open', 'gitlane_overview']);
    assert.deepEqual(manifest.mcpApps.ui.resources, []);
    assert.deepEqual(manifest.mcpApps.ui.tools.gitlane_open, { visibility: ['app'] });
    assert.deepEqual(
      manifest.mcpApps.host.contributions.map((item) => [item.id, item.position, item.tool]),
      [
        ['open', 'session.menu', 'gitlane_open'],
        ['open-header', 'session.header', 'gitlane_open']
      ]
    );
  });

  it('points at files that exist and keeps the icon under Cindy\'s size limit', async () => {
    const manifest = await readJson('ghost.json');
    const referenced = [
      manifest.entry,
      manifest.taskView.html,
      manifest.panel.html,
      manifest.node.entry,
      manifest.icon,
      ...Object.values(manifest.locales),
      ...Object.values(manifest.readme)
    ];
    for (const file of referenced) assert.equal(await exists(file), true, `${file} must exist`);
    for (const file of ['ui/bridge.js', 'ui/monaco-worker.js', 'ui/monaco/vs/loader.js']) {
      assert.equal(await exists(file), true, `${file} must exist`);
    }
    assert.equal(await exists('panel.html'), false);
    assert.equal(await exists('panel.js'), false);
    assert.equal(await exists('panel.css'), false);
    const icon = await fs.stat(path.join(root, manifest.icon));
    assert.ok(icon.size <= 180 * 1024, `icon is ${icon.size} bytes, limit is 180 KiB`);
  });

  it('ships complete English and Simplified Chinese locale files', async () => {
    const manifest = await readJson('ghost.json');
    const en = await readJson(manifest.locales.en);
    const zh = await readJson(manifest.locales['zh-CN']);
    for (const locale of [en, zh]) {
      assert.ok(locale.name && locale.description && locale.whenToUse);
      assert.equal(typeof locale.panel.title, 'string');
      assert.equal(typeof locale.taskView.title, 'string');
      assert.equal(typeof locale.tools.gitlane_open.description, 'string');
      assert.equal(typeof locale.tools.gitlane_overview.description, 'string');
      for (const pointer of ['/properties/repoPath', '/properties/branch', '/properties/maxCommits']) {
        assert.equal(typeof locale.tools.gitlane_overview.parameters[pointer].description, 'string');
      }
    }
    assert.notEqual(en.description, zh.description);
  });

  it('embeds the original Gitlane Svelte UI and keeps the panel CSP-friendly', async () => {
    const html = await readText('ui/index.html');
    const scriptTags = [...html.matchAll(/<script\b[^>]*>/gi)].map((match) => match[0]);
    assert.ok(scriptTags.length >= 2);
    for (const tag of scriptTags) assert.match(tag, /\bsrc="\/[^" ]+"/);
    assert.doesNotMatch(html, /\son[a-z]+\s*=/i);
    assert.match(html, /src="\/ui\/bridge\.js"/);
    assert.match(html, /src="\/ui\/assets\//);

    const main = await readText('main.js');
    assert.match(main, /BroadcastChannel/);
    assert.match(main, /cindy\.node\.request/);
    assert.doesNotMatch(main, /child_process|node:fs|require\(/);

    const bridge = await readText('ui-public/bridge.js');
    assert.match(bridge, /\/app-context/);
    assert.match(bridge, /\/wake/);
    assert.match(bridge, /BroadcastChannel/);
    assert.match(bridge, /\/ui\/monaco\/vs\/loader\.js/);
    assert.match(bridge, /\/ui\/monaco-worker\.js/);

    const uiMain = await readText('ui-src/main.ts');
    assert.match(uiMain, /@gitlane-ui\/app\.css/);
    assert.match(uiMain, /@gitlane-ui\/App\.svelte/);
    assert.match(uiMain, /data-embed', 'cindy'/);

    const css = await readText('ui-src/cindy.css');
    assert.match(css, /--panel-bg/);
    assert.match(css, /--text-primary/);
    assert.match(css, /--border-default/);
    assert.match(css, /--hover: color-mix/);
    assert.match(css, /--selected: color-mix/);
  });

  it('uses argument arrays and disables interactive git prompts in the worker', async () => {
    const git = await readText('node/git.cjs');
    assert.match(git, /execFileAsync\('git', args/);
    assert.match(git, /GIT_TERMINAL_PROMPT: '0'/);
    assert.match(git, /GIT_OPTIONAL_LOCKS: '0'/);
    assert.match(git, /maxBuffer: MAX_BUFFER/);
    assert.doesNotMatch(git, /shell:\s*true/);
  });
});
