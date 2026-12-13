import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const packageRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const binDir = path.join(packageRoot, 'bin');

const arch = process.arch === 'x64' ? 'amd64' : process.arch;
const target = `${process.platform}-${arch}`;
const exe = process.platform === 'win32' ? '.exe' : '';
const source = path.join(binDir, `gitlane-${target}${exe}`);
const destination = path.join(binDir, `gitlane${exe}`);

if (fs.existsSync(source)) {
	const current = fs.existsSync(destination) ? fs.statSync(destination) : null;
	const next = fs.statSync(source);
	if (!current || current.size !== next.size) {
		fs.copyFileSync(source, destination);
		fs.chmodSync(destination, 0o755);
	}
} else if (fs.existsSync(destination)) {
	// Development checkout: `npm run build` already produced the host binary.
} else if (fs.existsSync(path.join(packageRoot, 'go', 'go.mod'))) {
	// Source checkout: build the host binary now (needs Go), or let `npm run build` do it.
	try {
		execFileSync('go', ['build', '-trimpath', '-ldflags', '-s -w', '-o', destination, './cmd/gitlane'], {
			cwd: path.join(packageRoot, 'go'),
			stdio: 'inherit'
		});
		fs.chmodSync(destination, 0o755);
	} catch {
		console.warn('Gitlane backend not built yet. Run `npm run build` with Go 1.22+ installed.');
	}
} else {
	console.error(
		`No Gitlane backend binary for ${target}. Reinstall the package, or build from source with Go installed.`
	);
	process.exit(1);
}
