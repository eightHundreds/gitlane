import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const packageRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
export const repoRoot = path.resolve(packageRoot, '..', '..');
export const platformsRoot = path.join(repoRoot, 'platforms');

export const platformTargets = [
	{ dir: 'darwin-arm64', packageName: 'gitlane-darwin-arm64', goos: 'darwin', goarch: 'arm64', binary: 'gitlane' },
	{ dir: 'darwin-x64', packageName: 'gitlane-darwin-x64', goos: 'darwin', goarch: 'amd64', binary: 'gitlane' },
	{ dir: 'linux-x64', packageName: 'gitlane-linux-x64', goos: 'linux', goarch: 'amd64', binary: 'gitlane' },
	{ dir: 'linux-arm64', packageName: 'gitlane-linux-arm64', goos: 'linux', goarch: 'arm64', binary: 'gitlane' },
	{ dir: 'win32-x64', packageName: 'gitlane-win32-x64', goos: 'windows', goarch: 'amd64', binary: 'gitlane.exe' }
];

export function platformDir(target) {
	return path.join(platformsRoot, target.dir);
}

export function platformBinary(target) {
	return path.join(platformDir(target), target.binary);
}
