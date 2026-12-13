import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const packageRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const goRoot = path.join(packageRoot, 'go');
const binDir = path.join(packageRoot, 'bin');
const binary = path.join(binDir, process.platform === 'win32' ? 'gitlane.exe' : 'gitlane');

if (!process.argv.includes('--keep-dist')) {
	fs.rmSync(path.join(packageRoot, 'dist'), { recursive: true, force: true });
}
fs.mkdirSync(binDir, { recursive: true });

try {
	execFileSync('go', ['build', '-trimpath', '-ldflags', '-s -w', '-o', binary, './cmd/gitlane'], {
		cwd: goRoot,
		stdio: 'inherit'
	});
} catch (error) {
	if (error && typeof error === 'object' && error.code === 'ENOENT') {
		console.error('Go is required to build Gitlane. Install it from https://go.dev/dl/');
	} else {
		console.error('Failed to build the Go backend.');
	}
	process.exit(1);
}

const size = fs.statSync(binary).size;
console.log(`Built ${path.relative(packageRoot, binary)} (${(size / 1024 / 1024).toFixed(1)} MB)`);
