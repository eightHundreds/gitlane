import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { packageRoot, platformBinary, platformDir, platformTargets, repoRoot } from './platforms.mjs';

const goRoot = path.join(packageRoot, 'go');

for (const target of platformTargets) {
	fs.mkdirSync(platformDir(target), { recursive: true });
	const output = platformBinary(target);
	execFileSync('go', ['build', '-trimpath', '-ldflags', '-s -w', '-o', output, './cmd/gitlane'], {
		cwd: goRoot,
		stdio: 'inherit',
		env: { ...process.env, GOOS: target.goos, GOARCH: target.goarch, CGO_ENABLED: '0' }
	});
	fs.chmodSync(output, 0o755);
	const size = fs.statSync(output).size;
	console.log(`Built ${path.relative(repoRoot, output)} (${(size / 1024 / 1024).toFixed(1)} MB)`);
}
