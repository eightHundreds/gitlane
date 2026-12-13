# gitlane-monorepo

Workspace monorepo for **Gitlane** — a local web UI for a git commit graph (colored lanes, inline details, Monaco diffs) — and its plugins.

| Package | Description |
| --- | --- |
| [`packages/gitlane`](packages/gitlane) | The `gitlane` CLI, the HTTP server, and the browser UI. Published to npm as [`gitlane`](https://www.npmjs.com/package/gitlane). |
| [`packages/alma-plugin`](packages/alma-plugin) | Alma plugin that embeds the Gitlane graph in Alma's right-hand sidebar, with a status bar button, commands, and the `open_git_graph` AI tool. |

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
package.json               npm workspaces root (private, scripts build gitlane first)
packages/gitlane/          the published `gitlane` package (src, ui, test, dist)
packages/alma-plugin/      the Alma plugin (src, manifest.json, sidebar.html, scripts, test)
scripts/record-demo.mjs    regenerates docs/demo.gif (imports packages/gitlane)
docs/                      README assets
```

## Scripts (run from the repo root)

```bash
npm install              # installs every workspace, hoists shared deps
npm run build            # builds gitlane first, then @gitlane/alma-plugin
npm test                 # tests gitlane, then @gitlane/alma-plugin
npm start                # node packages/gitlane/dist/cli.js
npm run install:alma-plugin  # build + link the plugin into ~/.config/alma/plugins
```

`packages/alma-plugin` compiles against `gitlane`'s published types, so the root
`build`/`test` scripts always build `gitlane` first (a clean checkout works).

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

## Alma plugin

`packages/alma-plugin` wraps the same server as an [Alma](https://alma.dev) plugin:
it embeds Gitlane in-process, serves the UI with `?embed=alma`, and drives Alma's
right-hand Artifact Sidebar through Alma's local REST API (`POST /api/iab/navigate`).

```bash
npm run install:alma-plugin    # build + symlink into ~/.config/alma/plugins/gitlane-sidebar
# then restart Alma, or: curl -X POST http://127.0.0.1:23001/api/plugins/refresh
```

- Status bar: `Git Graph` → `<repo> (<branch>)` for the active thread, click to open.
- Commands: **Git Graph: Open in Sidebar**, **Open Repository in Sidebar…**,
  **Refresh Sidebar View**, **Stop Local Server**.
- AI tool: `open_git_graph` (`{ repoPath?: string }`).
- Settings: `gitlane.autoFollowThread`, `gitlane.host`, `gitlane.port`,
  `gitlane.almaApiUrl`, `gitlane.defaultRepo`.

The sidebar UI is responsive: at 380–600px the toolbar wraps into compact rows,
the Date/Author/Commit columns drop out progressively, and the inline details panel
fits the sidebar. Details, install flags (`--copy`, `--dir`, `--uninstall`), and
tests are documented in [`packages/alma-plugin/README.md`](packages/alma-plugin/README.md).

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
