import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const packageRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const goRoot = path.join(packageRoot, 'go');
const binDir = path.join(packageRoot, 'bin');

const targets = [
	['darwin', 'arm64'],
	['darwin', 'amd64'],
	['linux', 'amd64'],
	['linux', 'arm64'],
	['windows', 'amd64']
];

fs.mkdirSync(binDir, { recursive: true });

for (const [goos, goarch] of targets) {
	const suffix = goos === 'windows' ? '.exe' : '';
	const output = path.join(binDir, `gitlane-${goos}-${goarch}${suffix}`);
	execFileSync('go', ['build', '-trimpath', '-ldflags', '-s -w', '-o', output, './cmd/gitlane'], {
		cwd: goRoot,
		stdio: 'inherit',
		env: { ...process.env, GOOS: goos, GOARCH: goarch, CGO_ENABLED: '0' }
	});
	const size = fs.statSync(output).size;
	console.log(`Built ${path.basename(output)} (${(size / 1024 / 1024).toFixed(1)} MB)`);
}
