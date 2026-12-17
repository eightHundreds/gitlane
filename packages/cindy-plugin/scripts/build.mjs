import fs from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';
import { svelte, vitePreprocess } from '@sveltejs/vite-plugin-svelte';

const here = path.dirname(fileURLToPath(import.meta.url));
const packageRoot = path.resolve(here, '..');
const repoRoot = path.resolve(packageRoot, '../..');
const outDir = path.join(packageRoot, 'ui');
const require = createRequire(import.meta.url);

let monacoRoot;
try {
	monacoRoot = path.dirname(require.resolve('monaco-editor/package.json'));
} catch {
	monacoRoot = path.join(repoRoot, 'node_modules/monaco-editor');
}

await build({
	configFile: false,
	root: path.join(packageRoot, 'ui-src'),
	base: '/ui/',
	publicDir: path.join(packageRoot, 'ui-public'),
	plugins: [svelte({ preprocess: vitePreprocess() })],
	resolve: {
		alias: {
			'@gitlane': path.join(repoRoot, 'packages/gitlane/src'),
			'@gitlane-ui': path.join(repoRoot, 'packages/gitlane/ui/src')
		}
	},
	build: {
		outDir,
		emptyOutDir: true,
		sourcemap: false
	}
});

await fs.cp(path.join(monacoRoot, 'min', 'vs'), path.join(outDir, 'monaco', 'vs'), { recursive: true });

console.log(`Built Cindy task page assets in ${path.relative(repoRoot, outDir)}`);
