# gitlane-monorepo

Workspace monorepo for **Gitlane** — a local web UI for a git commit graph (colored lanes, inline details, Monaco diffs) — and its plugins.

| Package | Description |
| --- | --- |
| [`packages/gitlane`](packages/gitlane) | The `gitlane` CLI, the Go HTTP backend, and the browser UI. Published to npm as [`gitlane`](https://www.npmjs.com/package/gitlane). |
| [`packages/alma-plugin`](packages/alma-plugin) | Alma plugin that embeds the Gitlane graph in Alma's right-hand sidebar, with a status bar button, commands, and the `open_git_graph` AI tool. |
| [`packages/cindy-plugin`](packages/cindy-plugin) | Cindy plugin that embeds Gitlane's original UI in the current task's right-hand sidebar tab, backed by a bundled Node worker (no local HTTP server). |
| [`packages/gitlane-protocol`](packages/gitlane-protocol) | Canonical HTTP API contract shared by the Go kernel, the web UI, and the Cindy Node compatibility backend. |

`[CONTEXT.md](CONTEXT.md)` documents the domain vocabulary; `[docs/](docs)` holds assets used in the READMEs.

## Quick start

```bash
npm install
npm run build
npm start -- /path/to/repo     # or: packages/gitlane/bin/gitlane /path/to/repo
```

Building from source needs Go 1.22+ (`go` on `PATH`); the published npm package
ships prebuilt binaries for macOS, Linux, and Windows.

Install the published CLI globally instead:

```bash
npm install -g gitlane
gitlane /path/to/repo
```

Or install the native binary with Homebrew:

```bash
brew tap eightHundreds/gitlane
brew trust eightHundreds/gitlane   # Homebrew 7+
brew install --cask gitlane        # macOS binary, no Xcode/CLT requirement
```

The formula lives in [`eightHundreds/homebrew-gitlane`](https://github.com/eightHundreds/homebrew-gitlane).
On Linux (or macOS with current Command Line Tools), use `brew install gitlane`.

![Gitlane 使用演示：浏览提交图、展开详情、左右 diff、右键分支](https://raw.githubusercontent.com/eightHundreds/gitlane/main/docs/demo.gif)

## Repository layout

```
package.json               npm workspaces root (private, scripts build gitlane first)
packages/gitlane/          the published `gitlane` package (go, src, ui, test, dist)
platforms/                 per-platform npm packages (gitlane-<platform>-<arch>) holding the Go binaries
packages/alma-plugin/      the Alma plugin (src, manifest.json, sidebar.html, scripts, test)
packages/cindy-plugin/     the Cindy plugin (ghost.json, main.js, ui-src/ui, node worker, locales, test)
packages/gitlane-protocol/ canonical API contract (protocol.json, README, parity tests)
scripts/record-demo.mjs    regenerates docs/demo.gif (imports packages/gitlane)
docs/                      README assets
```

## Scripts (run from the repo root)

```bash
npm install              # installs every workspace, hoists shared deps
npm run build            # builds gitlane, @gitlane/alma-plugin, then @gitlane/cindy-plugin
npm test                 # tests gitlane, @gitlane/protocol, @gitlane/alma-plugin, then @gitlane/cindy-plugin
npm start                # packages/gitlane/bin/gitlane
npm run install:alma-plugin  # build + link the plugin into ~/.config/alma/plugins
```

The root `build`/`test` scripts always build the Go backend and UI first.

## Development

```bash
git clone https://github.com/eightHundreds/gitlane.git
cd gitlane
npm install
npm run build
packages/gitlane/bin/gitlane /path/to/repo
```

Try it against the repo itself:

```bash
npm start -- .
```

## Programmatic use

The backend is a native binary, so host apps spawn it instead of importing it.
`--json` prints one startup line with the URL and CSRF token:

```bash
gitlane --json --no-open --port 0 /path/to/repo
# {"url":"http://127.0.0.1:52341/","host":"127.0.0.1","port":52341,"repo":"…","csrfToken":"…"}
```

`--resolve <path>` prints the git top-level and `--info <path>` prints repo state
as JSON. Send `SIGTERM` to stop the server.

## Alma plugin

`packages/alma-plugin` wraps the same server as an [Alma](https://alma.dev) plugin:
it spawns one Go backend per repository, serves the UI with `?embed=alma`, and drives Alma's
right-hand Artifact Sidebar through Alma's local REST API (`POST /api/iab/navigate`).
Idle backends exit automatically after 30 minutes without a request.

```bash
npm run install:alma-plugin    # build + symlink into ~/.config/alma/plugins/gitlane-sidebar
# then restart Alma, or: curl -X POST http://127.0.0.1:23001/api/plugins/refresh
```

- Status bar: `Git Graph` → `<repo> (<branch>)` for the active thread, click to open.
- Commands: **Git Graph: Open in Sidebar**, **Open Repository in Sidebar…**,
  **Refresh Sidebar View**, **Stop Local Server**.
- AI tool: `open_git_graph` (`{ repoPath?: string }`).
- Settings: `gitlane.autoFollowThread`, `gitlane.host`, `gitlane.port`, `gitlane.idleTimeoutMinutes`,
  `gitlane.almaApiUrl`, `gitlane.defaultRepo`.

The sidebar UI is responsive: at 380–600px the toolbar wraps into compact rows,
the Date/Author/Commit columns drop out progressively, and the inline details panel
fits the sidebar. Details, install flags (`--copy`, `--dir`, `--uninstall`), and
tests are documented in [`packages/alma-plugin/README.md`](packages/alma-plugin/README.md).

## Cindy plugin

`packages/cindy-plugin` packages Gitlane as a [Cindy](https://github.com/makecindy/cindy) plugin:

- **Original UI in the task sidebar** — the task tab builds and embeds `packages/gitlane/ui` directly, mapping Gitlane's CSS variables to Cindy's theme tokens instead of reimplementing the interface.
- **No local HTTP server** — the tab relays the original UI's `/api/*` requests through `BroadcastChannel` to `main.js`, which calls a bundled Node worker over `cindy.node.request`; the worker implements the Gitlane API with system `git` argument arrays, including the UI's Git actions.

```bash
npm test --workspace=@gitlane/cindy-plugin
```

Pack or install it from Cindy with `ghost_forge_pack({ dir: "packages/cindy-plugin" })` or `ghost_forge_install`. See [`packages/cindy-plugin/README.md`](packages/cindy-plugin/README.md).

Both backend implementations speak the same contract in [`packages/gitlane-protocol/protocol.json`](packages/gitlane-protocol/protocol.json); `npm test --workspace=@gitlane/protocol` checks routes, actions, constants, and live Go/Node response shapes.

## Release

The git tag must match `packages/gitlane/package.json` — tag `v1.3.1` releases `gitlane@1.3.1`.
Pushing the tag also uploads `gitlane-<version>-<os>-<arch>.tar.gz` assets for Homebrew.
When releasing a new version, bump the formula in `homebrew-gitlane` (asset IDs and sha256).
Pushing the tag runs GitHub Actions: tests, `npm publish --workspace=packages/gitlane`, then a GitHub Release.

```bash
npm version patch --workspace=packages/gitlane   # or minor / major
git push origin main --follow-tags
```

The repo needs the `NPM_TOKEN` secret (an **Automation** token from
[npm Access Tokens](https://www.npmjs.com/settings/~/tokens); a *Publish* token would require OTP and fail in CI).

## License

MIT. See [LICENSE](LICENSE).
