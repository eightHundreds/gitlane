import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const packageRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const repoRoot = path.resolve(packageRoot, '..', '..');
const version = JSON.parse(fs.readFileSync(path.join(packageRoot, 'package.json'), 'utf8')).version;
const outDir = path.join(repoRoot, 'release');

const targets = [
	['darwin', 'arm64'],
	['darwin', 'amd64'],
	['linux', 'amd64'],
	['linux', 'arm64']
];

fs.mkdirSync(outDir, { recursive: true });

for (const [goos, goarch] of targets) {
	const exe = goos === 'windows' ? '.exe' : '';
	const binary = path.join(packageRoot, 'bin', `gitlane-${goos}-${goarch}${exe}`);
	if (!fs.existsSync(binary)) {
		console.error(`Missing ${path.relative(packageRoot, binary)}. Run build:all first.`);
		process.exit(1);
	}
	const staging = fs.mkdtempSync(path.join(os.tmpdir(), 'gitlane-release-'));
	const root = path.join(staging, `gitlane-${version}-${goos}-${goarch}`);
	fs.mkdirSync(path.join(root, 'bin'), { recursive: true });
	fs.copyFileSync(binary, path.join(root, 'bin', `gitlane${exe}`));
	fs.chmodSync(path.join(root, 'bin', `gitlane${exe}`), 0o755);
	fs.cpSync(path.join(packageRoot, 'dist', 'ui'), path.join(root, 'dist', 'ui'), { recursive: true });
	fs.cpSync(
		path.join(repoRoot, 'node_modules', 'monaco-editor', 'min'),
		path.join(root, 'node_modules', 'monaco-editor', 'min'),
		{ recursive: true }
	);
	for (const file of ['LICENSE', 'README.md']) {
		fs.copyFileSync(path.join(packageRoot, file), path.join(root, file));
	}
	fs.writeFileSync(path.join(root, '.gitlane-release'), `${goos}-${goarch}\n`);

	const archive = path.join(outDir, `gitlane-${version}-${goos}-${goarch}.tar.gz`);
	execFileSync('tar', ['-czf', archive, '-C', staging, path.basename(root)], { stdio: 'inherit' });
	fs.rmSync(staging, { recursive: true, force: true });
	const size = fs.statSync(archive).size;
	console.log(`Packaged ${path.basename(archive)} (${(size / 1024 / 1024).toFixed(1)} MB)`);
}
