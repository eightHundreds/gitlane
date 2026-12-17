import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const repoRoot = path.resolve(packageRoot, '../..');
const readJson = async (relative) => JSON.parse(await fs.readFile(path.join(packageRoot, relative), 'utf8'));
const readText = async (relative) => fs.readFile(path.join(repoRoot, relative), 'utf8');

function uniqueSorted(values) {
  return [...new Set(values)].sort();
}

function matchAll(source, regex, group = 1) {
  return [...source.matchAll(regex)].map((match) => match[group]);
}

describe('Gitlane protocol contract', () => {
  it('has a valid versioned contract with unique routes and actions', async () => {
    const protocol = await readJson('protocol.json');
    assert.equal(protocol.protocolVersion, 1);
    assert.equal(protocol.constants.uncommittedHash, '*');
    assert.equal(protocol.constants.defaultMaxCommits, 300);
    assert.ok(protocol.routes.length >= 8);
    assert.ok(protocol.actions.length >= 25);

    const routeKeys = protocol.routes.map((route) => `${route.method} ${route.path}`);
    assert.equal(new Set(routeKeys).size, routeKeys.length);
    for (const route of protocol.routes) {
      assert.match(route.method, /^(GET|POST)$/);
      assert.match(route.path, /^\/api\/[a-z]+$/);
      assert.ok(route.response, `${route.path} must declare a response shape`);
    }
    const actionNames = protocol.actions.map((action) => action.name);
    assert.equal(new Set(actionNames).size, actionNames.length);
    for (const action of protocol.actions) {
      assert.match(action.name, /^[a-z][A-Za-z0-9]*$/);
      assert.ok(Array.isArray(action.params));
    }
  });

  it('keeps the Go server routes in sync with the contract', async () => {
    const protocol = await readJson('protocol.json');
    const expected = uniqueSorted(protocol.routes.map((route) => route.path));
    const server = await readText('packages/gitlane/go/internal/server/server.go');
    const healthAndGet = server.slice(server.indexOf('func (s *Server) handleGet'), server.indexOf('func (s *Server) sendJSON'));
    const getRoutes = matchAll(healthAndGet, /case "(\/api\/[a-z]+)":/g);
    const actionRoute = matchAll(server, /r\.URL\.Path == "(\/api\/action)"/g);
    assert.deepEqual(uniqueSorted([...getRoutes, ...actionRoute]), expected);
  });

  it('keeps the Go action list in sync with the contract', async () => {
    const protocol = await readJson('protocol.json');
    const expected = uniqueSorted(protocol.actions.map((action) => action.name));
    const actions = await readText('packages/gitlane/go/internal/actions/actions.go');
    const mapSource = actions.slice(actions.indexOf('var actionMap = map[string]actionFunc'));
    const actual = matchAll(mapSource, /^\t"([A-Za-z0-9]+)":/gm);
    assert.deepEqual(uniqueSorted(actual), expected);
  });

  it('keeps the Cindy Node compatibility routes in sync with the contract', async () => {
    const protocol = await readJson('protocol.json');
    const expected = uniqueSorted(protocol.routes.map((route) => route.path));
    const api = await readText('packages/cindy-plugin/node/api.cjs');
    const getRoutes = matchAll(api, /case '(\/api\/[a-z]+)':/g);
    const actionRoutes = matchAll(api, /url\.pathname === '(\/api\/action)'/g);
    assert.deepEqual(uniqueSorted([...getRoutes, ...actionRoutes]), expected);
  });

  it('keeps the Cindy Node action list in sync with the contract', async () => {
    const protocol = await readJson('protocol.json');
    const expected = uniqueSorted(protocol.actions.map((action) => action.name));
    const source = await readText('packages/cindy-plugin/node/actions.cjs');
    const mapSource = source.slice(source.indexOf('const actionMap = {'), source.indexOf('async function runAction'));
    const actual = matchAll(mapSource, /^\s*([a-zA-Z0-9]+)\s*[:,]/gm);
    assert.deepEqual(uniqueSorted(actual), expected);
  });

  it('keeps the sentinel and commit defaults aligned across implementations', async () => {
    const protocol = await readJson('protocol.json');
    const uncommitted = protocol.constants.uncommittedHash;
    const defaultMax = protocol.constants.defaultMaxCommits;

    const tsConstants = await readText('packages/gitlane/src/constants.ts');
    assert.match(tsConstants, new RegExp(`export const UNCOMMITTED = '${uncommitted.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}';`));
    assert.match(tsConstants, new RegExp(`export const DEFAULT_MAX_COMMITS = ${defaultMax};`));

    const goModel = await readText('packages/gitlane/go/internal/model/types.go');
    assert.match(goModel, new RegExp(`const Uncommitted = "${uncommitted.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"`));
    assert.match(goModel, new RegExp(`const DefaultMaxCommits = ${defaultMax}`));

    const nodeGraph = await readText('packages/cindy-plugin/node/graph.cjs');
    assert.match(nodeGraph, new RegExp(`const UNCOMMITTED = '${uncommitted.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}';`));
    assert.match(nodeGraph, new RegExp(`const DEFAULT_MAX_COMMITS = ${defaultMax};`));
  });
});
