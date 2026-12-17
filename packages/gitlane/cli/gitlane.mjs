#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const exe = process.platform === 'win32' ? 'gitlane.exe' : 'gitlane';
const localBinary = fileURLToPath(new URL(`../bin/${exe}`, import.meta.url));

function resolveBinary() {
	if (existsSync(localBinary)) return localBinary;
	try {
		const packageJson = require.resolve(`gitlane-${process.platform}-${process.arch}/package.json`);
		const installed = path.join(path.dirname(packageJson), exe);
		if (existsSync(installed)) return installed;
	} catch {
		// The platform package is optional; fall through to the error below.
	}
	return null;
}

const binary = resolveBinary();
if (!binary) {
	console.error(
		`gitlane: no native backend available for ${process.platform}-${process.arch}.\n` +
			'Install gitlane with optional dependencies enabled, or download a release from https://github.com/eightHundreds/gitlane/releases.'
	);
	process.exit(1);
}

const child = spawn(binary, process.argv.slice(2), { stdio: 'inherit' });

for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
	process.on(signal, () => {
		if (child.exitCode === null && !child.killed) child.kill(signal);
	});
}

child.on('error', (error) => {
	console.error(`gitlane: failed to start ${binary}: ${error.message}`);
	process.exit(1);
});

child.on('exit', (code, signal) => {
	if (signal) {
		process.removeAllListeners(signal);
		process.kill(process.pid, signal);
		return;
	}
	process.exit(code ?? 1);
});
