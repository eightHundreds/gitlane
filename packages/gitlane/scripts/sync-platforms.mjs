import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { packageRoot, platformDir, platformTargets, repoRoot } from './platforms.mjs';

const mainPackageJson = path.join(packageRoot, 'package.json');
const mainPackage = JSON.parse(fs.readFileSync(mainPackageJson, 'utf8'));
const version = mainPackage.version;

for (const target of platformTargets) {
	const file = path.join(platformDir(target), 'package.json');
	const pkg = JSON.parse(fs.readFileSync(file, 'utf8'));
	pkg.version = version;
	fs.writeFileSync(file, `${JSON.stringify(pkg, null, 2)}\n`);
}

mainPackage.optionalDependencies = Object.fromEntries(
	platformTargets.map((target) => [target.packageName, version])
);
fs.writeFileSync(mainPackageJson, `${JSON.stringify(mainPackage, null, 2)}\n`);
console.log(`Synced platform packages to ${version}`);

if (process.argv.includes('--update-lock')) {
	execFileSync('npm', ['install', '--package-lock-only', '--ignore-scripts'], {
		cwd: repoRoot,
		stdio: 'inherit'
	});
}
