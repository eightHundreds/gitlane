import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const packageRoot = fileURLToPath(new URL('..', import.meta.url));

function binaryPath() {
	return path.join(packageRoot, 'bin', process.platform === 'win32' ? 'gitlane.exe' : 'gitlane');
}

/** Start the Go backend for tests and wait for its `--json` startup line. */
export function listenGitGraph({ repo, host = '127.0.0.1', port = 0 }) {
	const child = spawn(
		binaryPath(),
		['--json', '--no-open', '--host', host, '--port', String(port), repo],
		{ stdio: ['ignore', 'pipe', 'pipe'] }
	);
	child.stdout.setEncoding('utf8');
	child.stderr.setEncoding('utf8');
	let stderr = '';
	child.stderr.on('data', (chunk) => {
		stderr += chunk;
	});

	return new Promise((resolve, reject) => {
		let stdout = '';
		let settled = false;
		const fail = (error) => {
			if (settled) return;
			settled = true;
			child.kill('SIGKILL');
			reject(error);
		};
		child.once('error', fail);
		child.once('exit', (code) =>
			fail(new Error(`gitlane exited before listening (code ${code}): ${stderr}`))
		);
		child.stdout.on('data', (chunk) => {
			stdout += chunk;
			const newline = stdout.indexOf('\n');
			if (newline < 0) return;
			let info;
			try {
				info = JSON.parse(stdout.slice(0, newline));
			} catch (error) {
				fail(error instanceof Error ? error : new Error(String(error)));
				return;
			}
			settled = true;
			child.removeAllListeners('exit');
			child.removeAllListeners('error');
			let closed = false;
			const close = (callback) =>
				new Promise((done) => {
					const finish = () => {
						if (closed) {
							done();
							return;
						}
						closed = true;
						done();
						callback?.();
					};
					if (child.exitCode !== null) {
						finish();
						return;
					}
					child.once('exit', finish);
					child.kill('SIGTERM');
				});
			resolve({
				repo: info.repo,
				host: info.host,
				port: info.port,
				url: info.url,
				csrfToken: info.csrfToken,
				process: child,
				server: { close }
			});
		});
	});
}
