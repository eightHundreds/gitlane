import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const packageRoot = fileURLToPath(new URL('..', import.meta.url));
const pkg = JSON.parse(fs.readFileSync(path.join(packageRoot, 'package.json'), 'utf8'));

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
});
