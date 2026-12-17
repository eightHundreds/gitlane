import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const packageRoot = fileURLToPath(new URL('..', import.meta.url));
const repoRoot = path.resolve(packageRoot, '..', '..');
const pkg = JSON.parse(fs.readFileSync(path.join(packageRoot, 'package.json'), 'utf8'));

const platforms = [
	['darwin-arm64', 'gitlane-darwin-arm64', 'darwin', 'arm64'],
	['darwin-x64', 'gitlane-darwin-x64', 'darwin', 'x64'],
	['linux-x64', 'gitlane-linux-x64', 'linux', 'x64'],
	['linux-arm64', 'gitlane-linux-arm64', 'linux', 'arm64'],
	['win32-x64', 'gitlane-win32-x64', 'win32', 'x64']
];

describe('published package files', () => {
	it('ships every script referenced by install lifecycle hooks', () => {
		const files = pkg.files || [];
		for (const hook of ['preinstall', 'install', 'postinstall']) {
			const command = pkg.scripts?.[hook];
			if (!command) continue;
			const script = command.match(/\b([\w./-]+\.(?:m?js|cjs))\b/)?.[1];
			if (!script) continue;
			assert.ok(fs.existsSync(path.join(packageRoot, script)), `${hook} script ${script} is missing`);
			const shipped = files.some(
				(entry) => entry === script || entry === 'scripts' || entry === script.replace(/^\.\//, '')
			);
			assert.ok(shipped, `${hook} script ${script} must be listed in package.json files`);
		}
	});

	it('ships the CLI launcher instead of platform binaries', () => {
		assert.equal(pkg.bin?.gitlane, 'cli/gitlane.mjs');
		assert.ok(fs.existsSync(path.join(packageRoot, 'cli', 'gitlane.mjs')));
		assert.ok(pkg.files.includes('cli'));
		assert.ok(!pkg.files.includes('bin'), 'native binaries must stay out of the main tarball');
	});

	it('depends on one optional package per supported platform', () => {
		const optional = pkg.optionalDependencies || {};
		for (const [dir, name, os, cpu] of platforms) {
			assert.equal(optional[name], pkg.version, `${name} must pin the gitlane version`);
			const manifestPath = path.join(repoRoot, 'platforms', dir, 'package.json');
			assert.ok(fs.existsSync(manifestPath), `${manifestPath} is missing`);
			const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
			assert.equal(manifest.name, name);
			assert.equal(manifest.version, pkg.version);
			assert.deepEqual(manifest.os, [os]);
			assert.deepEqual(manifest.cpu, [cpu]);
			assert.ok(manifest.files.includes(dir === 'win32-x64' ? 'gitlane.exe' : 'gitlane'));
		}
	});
});
