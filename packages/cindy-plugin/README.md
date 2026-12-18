# @gitlane/cindy-plugin

A [Cindy](https://github.com/makecindy/cindy) plugin that brings Gitlane's original commit-graph UI into the current task's right-hand sidebar tab.

## Interface

The task tab embeds the original Svelte UI from `packages/gitlane/ui` instead of reimplementing a lightweight panel: the commit graph, branch/tag/remote/stash refs, search, commit details, file list/tree, Monaco file diffs, context menus, and Git write actions keep Gitlane's existing interaction.

Cindy adaptation is limited to:

- **Original UI** — `ui/` is built by Vite from `packages/gitlane/ui`; the entry files are `ui-src/index.html` and `ui-src/main.ts`.
- **Cindy theme tokens** — `ui-src/cindy.css` maps Gitlane's CSS variables to Cindy's injected `--panel-bg`, `--surface`, `--text-primary`, `--border-default`, and related tokens. Light/dark is owned by the host, so the redundant in-tab theme toggle is hidden.
- **Host language** — the task tab reads the host locale from `/app-context`; when the host changes language, a `BroadcastChannel` notification reloads the tab.
- **Per-task workspace detection** — no folder picker or path input. The task tab identifies its task from the URL's `session` query parameter; `main.js` resolves that task's workspace (also accepting `did-session-switched` and `sessionContext` updates) and shows each task's own local Git repository. A global sidebar panel is also declared so Gitlane appears under Plugins in the sidebar "+" menu and follows the active task workspace.
- **Opened on demand** — the tab is not pinned by default. Click Gitlane in the task title bar or choose Gitlane from the task menu to open the current task's tab; opening it again focuses the existing tab.
- **Tab bridge** — `ui/bridge.js` relays the original UI's same-origin `/api/*` fetches to `main.js` over `BroadcastChannel`, with `/wake`, retries using the same `reqId`, deduplication, and response caching. Monaco loads from the bundled `/ui/monaco/` assets rather than an external CDN.

## Backend

The shared API contract lives in [`packages/gitlane-protocol`](../gitlane-protocol/README.md) (`protocol.json`); `npm test --workspace=@gitlane/protocol` verifies routes, actions, and response shapes across the Go kernel and this Node implementation.

`node/worker.cjs` shells out to the system `git` executable and implements a compatibility layer for the original Gitlane HTTP API (`/api/commits`, `/api/details`, `/api/compare`, `/api/tag`, `/api/file`, `/api/diff`, `/api/action`). It does not start a local HTTP server or bundle a Go binary. Branch, tag, stash, merge, rebase, cherry-pick, reset, fetch/pull/push, and other UI actions are handled by `node/actions.cjs`.

```
Cindy task sidebar tab (original Gitlane Svelte UI, ui/index.html)
        │  BroadcastChannel + /wake + reqId retries
        ▼
main.js (task workspace resolution, locale, tool calls, tab bridge)
        │  cindy.node.request (JSON-RPC stdio)
        ▼
node/worker.cjs ──► system git CLI
```

## AI tool

`gitlane_overview` returns repository status, branches, and recent commits for the active task workspace or an explicit `repoPath`.

## Build and pack

`ui/` is a build output (ignored by the root `.gitignore`). Build it before installing:

```bash
npm run build --workspace=@gitlane/cindy-plugin
```

In Cindy, use `ghost_forge_install({ dir: "packages/cindy-plugin" })` to pack and update the local plugin in place, or `ghost_forge_pack` to only create a `.cindy` archive.

## Development

```bash
npm test --workspace=@gitlane/cindy-plugin
```

The tests build the task page first, then cover graph layout, the Node worker Git API and write actions, manifest/locale files, `main.js` bridge logic, and Chromium integration loading the real build output to verify the original UI, Cindy theme tokens, Monaco diff, error retry, empty state, and workspace switching.
