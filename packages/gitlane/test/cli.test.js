import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseCliArgs } from '../dist/cli.js';

const packageRoot = fileURLToPath(new URL('..', import.meta.url));

describe('CLI args', () => {
	it('parses repo, port, host, and --no-open', () => {
		const parsed = parseCliArgs(['/tmp/repo', '--port', '4000', '--host', '127.0.0.1', '--no-open']);
		assert.equal(parsed.repo, '/tmp/repo');
		assert.equal(parsed.port, 4000);
		assert.equal(parsed.host, '127.0.0.1');
		assert.equal(parsed.openBrowser, false);
		assert.equal(parsed.help, false);
	});

	it('returns help for -h', () => {
		assert.equal(parseCliArgs(['-h']).help, true);
	});
});

describe('CLI entry detection', () => {
	it('prints usage when launched through a symlinked node_modules dir', () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gitlane-bin-'));
		const nodeModules = path.join(dir, 'node_modules');
		const packageLink = path.join(nodeModules, 'gitlane');
		try {
			fs.mkdirSync(nodeModules);
			fs.symlinkSync(packageRoot, packageLink, 'dir');
			const entry = path.join(packageLink, 'dist', 'cli.js');
			const result = spawnSync(process.execPath, [entry, '-h'], { encoding: 'utf8' });
			assert.equal(result.status, 0);
			assert.match(result.stdout, /Usage: gitlane/);
		} finally {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});
});
