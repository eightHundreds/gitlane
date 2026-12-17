import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { packageRoot, platformBinary, platformTargets, repoRoot } from './platforms.mjs';

const version = JSON.parse(fs.readFileSync(path.join(packageRoot, 'package.json'), 'utf8')).version;
const outDir = path.join(repoRoot, 'release');
const releaseDirs = new Set(['darwin-arm64', 'darwin-x64', 'linux-x64', 'linux-arm64']);

fs.mkdirSync(outDir, { recursive: true });

for (const target of platformTargets.filter((entry) => releaseDirs.has(entry.dir))) {
	const binary = platformBinary(target);
	if (!fs.existsSync(binary)) {
		console.error(`Missing ${path.relative(repoRoot, binary)}. Run build:all first.`);
		process.exit(1);
	}
	const staging = fs.mkdtempSync(path.join(os.tmpdir(), 'gitlane-release-'));
	const root = path.join(staging, `gitlane-${version}-${target.goos}-${target.goarch}`);
	fs.mkdirSync(path.join(root, 'bin'), { recursive: true });
	const exe = target.goos === 'windows' ? '.exe' : '';
	fs.copyFileSync(binary, path.join(root, 'bin', `gitlane${exe}`));
	fs.chmodSync(path.join(root, 'bin', `gitlane${exe}`), 0o755);
	fs.cpSync(path.join(packageRoot, 'dist', 'ui'), path.join(root, 'dist', 'ui'), { recursive: true });
	for (const file of ['LICENSE', 'README.md']) {
		fs.copyFileSync(path.join(packageRoot, file), path.join(root, file));
	}
	fs.writeFileSync(path.join(root, '.gitlane-release'), `${target.goos}-${target.goarch}\n`);

	const archive = path.join(outDir, `gitlane-${version}-${target.goos}-${target.goarch}.tar.gz`);
	execFileSync('tar', ['-czf', archive, '-C', staging, path.basename(root)], { stdio: 'inherit' });
	fs.rmSync(staging, { recursive: true, force: true });
	const size = fs.statSync(archive).size;
	console.log(`Packaged ${path.basename(archive)} (${(size / 1024 / 1024).toFixed(1)} MB)`);
}
