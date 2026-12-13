# @gitlane/alma-plugin

Alma plugin that opens a [Gitlane](../gitlane) commit graph — colored lanes, refs,
inline details, and Monaco diffs — inside Alma's right-hand sidebar.

The plugin spawns the Gitlane **Go backend** (one process per repository) and points
Alma's Artifact Sidebar at it through Alma's local REST API (`POST /api/iab/navigate`).
No separate CLI, port juggling, or browser tab is needed: the graph follows the
thread you are working in.

## Features

- **Sidebar graph** — the full Gitlane UI (`?embed=alma`) inside Alma's preview
  panel, with a compact toolbar and a narrow-friendly table (secondary columns drop
  out so lanes, refs, and the commit subject stay readable at 380–600px).
- **Status bar button** — shows `Git Graph`, or `<repo> (<branch>)` once a thread
  with a git workspace is active. Clicking it opens the graph.
- **Auto-follow** — when the view is already open and you activate a thread in a
  different repository, the sidebar switches to that repository's graph.
- **AI tool** — `open_git_graph` lets Alma's assistant open the graph for a path.
- **Clean shutdown** — backend processes exit after 30 idle minutes by default,
  and are also terminated on `app.willQuit` and plugin deactivation.

## Install

```bash
# from the repo root: builds gitlane + the plugin, then symlinks it into Alma
npm run install:alma-plugin

# equivalent, with more control
npm run build --workspace=gitlane
npm run build --workspace=@gitlane/alma-plugin
node packages/alma-plugin/scripts/install.mjs            # symlink (default)
node packages/alma-plugin/scripts/install.mjs --copy     # copy instead
node packages/alma-plugin/scripts/install.mjs --dir /tmp/plugins/gitlane-sidebar
node packages/alma-plugin/scripts/install.mjs --uninstall
```

The default target is `~/.config/alma/plugins/gitlane-sidebar`. Afterwards either
restart Alma or `POST http://127.0.0.1:23001/api/plugins/refresh`; **Alma → Settings
→ Plugins** should list *Gitlane Git Graph*.

Both modes create a real directory at `~/.config/alma/plugins/gitlane-sidebar` (Alma
scans global plugins with `dirent.isDirectory()`, which skips top-level symlinks) and link
`node_modules` back to the monorepo so `gitlane`/`zod` resolve. The default mode symlinks
`manifest.json`, `sidebar.html`, `package.json`, and `dist/` inside that directory so
rebuilds take effect immediately; `--copy` copies those files instead.

## Commands

| Command | What it does |
| --- | --- |
| `Git Graph: Open in Sidebar` (`gitlane-sidebar.open`) | Resolve the repository (explicit argument → active thread workspace → `gitlane.defaultRepo` → QuickPick) and open it in the sidebar. |
| `Git Graph: Open Repository in Sidebar…` (`gitlane-sidebar.openRepo`) | Pick one of Alma's git workspaces from a QuickPick, or type a path. |
| `Git Graph: Refresh Sidebar View` (`gitlane-sidebar.refresh`) | Reload the sidebar view (restarting the embedded server if it was stopped). |
| `Git Graph: Stop Local Server` (`gitlane-sidebar.stop`) | Stop every embedded Gitlane server and reset the status bar. |

Command ids are registered with their **short** names (`open`, `openRepo`, …) —
Alma prefixes them with the plugin id, and `manifest.json` declares the full ids.

## AI tool

`open_git_graph` — parameters: `{ repoPath?: string }` (defaults to the active
thread's workspace). Returns:

```json
{
  "ok": true,
  "repo": "/Users/me/code/project",
  "branch": "main",
  "url": "http://127.0.0.1:53411/?embed=alma",
  "openedInSidebar": true
}
```

`warning` is added when Alma refused the sidebar navigation; the plugin then tries
`ui.openExternal(url)` and shows a notification with the URL so the graph is still
reachable.

## Settings

| Key | Type | Default | Meaning |
| --- | --- | --- | --- |
| `gitlane.autoFollowThread` | boolean | `true` | Switch the sidebar graph when a thread in another repository is activated. |
| `gitlane.host` | string | `"127.0.0.1"` | Interface the embedded Gitlane server binds to. |
| `gitlane.port` | number | `0` | Port for the embedded server (`0` = OS-assigned). A fixed port serves one repository at a time. |
| `gitlane.idleTimeoutMinutes` | number | `30` | Exit an Alma-started backend after this many minutes without an HTTP request (`0` disables it). |
| `gitlane.almaApiUrl` | string | `"http://127.0.0.1:23001"` | Alma's local REST API. |
| `gitlane.defaultRepo` | string | `""` | Repository to open when the active thread has no workspace. |

## How it works

```
Alma  ──thread.activated──▶  plugin  ──spawn gitlane --json──▶  http://127.0.0.1:PORT/?embed=alma
      ◀──POST /api/iab/navigate──  (AlmaApiClient)                ◀──iframe──  Artifact Sidebar
```

- `src/server-manager.ts` — one Gitlane backend process per resolved repo root,
  deduplicated in-flight starts, fixed-port handling (stop the previous repo
  before rebinding), idle-timeout cleanup, and prompt process shutdown.
- `src/alma-client.ts` — typed client for `/api/workspaces`, `/api/threads`,
  `/api/threads/:id`, `/api/iab/navigate`, `/api/iab/reload` with an injectable
  `fetch` and `AbortSignal.timeout` protection.
- `src/main.ts` — `activate(context)`: status bar, commands, the `open_git_graph`
  tool, `thread.activated` / `app.willQuit` hooks, and an `async dispose()` that
  awaits `stopAll()`.
- `sidebar.html` — host page used when Alma mounts the declared sidebar component
  directly: it embeds `?src=<loopback url>` (only `http://127.0.0.1`,
  `http://localhost`, `http://[::1]`) or reacts to `postMessage`, with a helpful
  empty state.

## Development

```bash
npm run build --workspace=@gitlane/alma-plugin   # tsc → dist/
npm test --workspace=@gitlane/alma-plugin        # build + node --test test/*.test.js
```

The tests run against real temporary git repositories and a real local mock of
Alma's REST API, so they cover the full `activate()` path (status bar, commands,
QuickPick/InputBox flows, auto-follow, sidebar navigation + fallback, disposal).

## Troubleshooting

- **`alma api 400: Local plugin installation requires workspace path`** — Alma 0.4.x's
  *Settings → Plugins → Install from local folder* dialog sends `source: "local"` to
  `POST /api/plugins`, which Alma's server rejects without a workspace path. Install via
  `npm run install:alma-plugin` instead, then refresh with
  `curl -X POST http://127.0.0.1:23001/api/plugins/refresh` (or restart Alma).
- **Nothing opens in the sidebar** — check that `gitlane.almaApiUrl` matches the
  running Alma (`POST /api/iab/navigate` must be reachable). The plugin falls back
  to the system browser and shows the URL.
- **"Not a git repository"** — the workspace path must be inside a git work tree.
- **Port already in use** — set `gitlane.port` to `0` (default) or stop the other
  process; with a fixed port the plugin releases it before serving a new repo.
