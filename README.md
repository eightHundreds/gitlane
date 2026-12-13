# gitlane-monorepo

Workspace monorepo for **Gitlane** — a local web UI for a git commit graph (colored lanes, inline details, Monaco diffs).

| Package | Description |
| --- | --- |
| [`packages/gitlane`](packages/gitlane) | The `gitlane` CLI, the HTTP server, and the browser UI. Published to npm as [`gitlane`](https://www.npmjs.com/package/gitlane). |

`[CONTEXT.md](CONTEXT.md)` documents the domain vocabulary; `[docs/](docs)` holds assets used in the READMEs.

## Quick start

```bash
npm install
npm run build
npm start -- /path/to/repo     # or: node packages/gitlane/dist/cli.js /path/to/repo
```

Install the published CLI globally instead:

```bash
npm install -g gitlane
gitlane /path/to/repo
```

![Gitlane 使用演示：浏览提交图、展开详情、左右 diff、右键分支](https://raw.githubusercontent.com/eightHundreds/gitlane/main/docs/demo.gif)

## Repository layout

```
package.json            npm workspaces root (private, scripts fan out to packages/*)
packages/gitlane/       the published `gitlane` package (src, ui, test, dist)
scripts/record-demo.mjs regenerates docs/demo.gif (imports packages/gitlane)
docs/                   README assets
```

## Scripts (run from the repo root)

```bash
npm install    # installs every workspace, hoists shared deps
npm run build  # build every workspace that has a build script
npm test       # test every workspace that has a test script
npm start      # node packages/gitlane/dist/cli.js
```

## Development

```bash
git clone https://github.com/eightHundreds/gitlane.git
cd gitlane
npm install
npm run build
node packages/gitlane/dist/cli.js /path/to/repo
```

Try it against the repo itself:

```bash
npm start -- .
```

## Programmatic use

`packages/gitlane` also publishes a library entry point, so a host app can embed the
server instead of shelling out to the CLI:

```js
import { listenGitGraph, resolveRepo, getCommits } from 'gitlane';

const repo = await resolveRepo(process.cwd());
const { server, url, csrfToken } = await listenGitGraph({ repo, host: '127.0.0.1', port: 0 });
console.log(`Gitlane on ${url}`);
// ...
server.close();
```

Subpath exports are available too: `gitlane/server`, `gitlane/git`, `gitlane/cli`.

## Release

The git tag must match `packages/gitlane/package.json` — tag `v1.2.1` releases `gitlane@1.2.1`.
Pushing the tag runs GitHub Actions: tests, `npm publish --workspace=packages/gitlane`, then a GitHub Release.

```bash
npm version patch --workspace=packages/gitlane   # or minor / major
git push origin main --follow-tags
```

The repo needs the `NPM_TOKEN` secret (an **Automation** token from
[npm Access Tokens](https://www.npmjs.com/settings/~/tokens); a *Publish* token would require OTP and fail in CI).

## License

MIT. See [LICENSE](LICENSE).
