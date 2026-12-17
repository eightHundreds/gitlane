# Gitlane domain

**File-change tree** — the grouped view of a commit’s (or compare’s) `FileChange` list: folders, basenames, rename labels (`old → new`), and depth. The module interface is `buildFileChangeTree`; HTML for the details pane is an adapter over those nodes.

**Uncommitted node** — the working-tree row (`hash` `*`) prepended when the worktree is dirty.

**Stash base** — the commit a stash was created from; stash rows sit immediately above that base in the newest-first list.

**Commit graph** — newest-first commits plus lane layout (`vertices`, `branches`) served to the UI. The module interface is `assembleCommitGraph` (stash insert, ref attach, lanes); `getCommits` is the git subprocess adapter.

**Embed mode** — the UI mounted with `?embed=alma` (Alma's right-hand sidebar) and an optional `?theme=dark|light`, or with `<html data-embed="cindy">` inside the Cindy panel. It marks `<html data-embed="...">`, fits the commit table to the sidebar width instead of scrolling it sideways, and drops the Date/Author/Commit columns as the viewport narrows. The URL theme overrides the initial paint only; the toolbar toggle wins from then on. In Cindy embed mode the host controls `color-scheme` and CSS variables, and the toolbar theme toggle is hidden.

**Plugin activation** — Alma imports `manifest.main` (`dist/main.js`) and calls `activate(context)`. Commands are registered with short names (`open`) because Alma prefixes them with the plugin id (`gitlane-sidebar.open`); `context.tools.register` gets an unprefixed tool id plus a `zod` schema. `activate` returns `{ dispose() }`, which must await `stopAll()` so Alma's deactivation timeout never fires.

**Embedded server** — `GitlaneServerManager` owns one Go backend process per resolved git root. A fixed `gitlane.port` serves one repo at a time (the previous process is stopped before rebinding); `port: 0` keeps a process per repo. Sidebar navigation goes through Alma's local REST API (`POST /api/iab/navigate`, `POST /api/iab/reload`).

**Protocol layer** — `packages/gitlane-protocol` holds the canonical HTTP API contract (`protocol.json`) shared by the Go kernel, the web UI, and the Cindy Node compatibility backend: `/api/*` routes, `POST /api/action` action names, sentinel/default constants, and response shapes. Its tests scan both implementations for route/action/constant drift and, once the Go binary is built, compare live Go and Node responses on a fixture repository.

**Cindy plugin** — `packages/cindy-plugin` is an independent Cindy package (not Alma): `ghost.json` declares a `taskView` (a per-task right-hand sidebar tab, not a pinned global panel), a `node` JSON-RPC worker, the `gitlane_overview` and `gitlane_open` tools, `session` event subscription, and the `history` host-tool group. The `gitlane_open` tool is exposed to the task menu and task title-bar contributions and calls `cindy.taskView` for the current task. Its task tab embeds the original Gitlane Svelte UI built from `packages/gitlane/ui` into `ui/index.html`; `ui/bridge.js` maps same-origin `/api/*` requests over `BroadcastChannel` with `/wake` and `reqId` retry/dedup and forwards the tab's `session` query parameter, while `main.js` resolves each task's workspace from that session id, `did-session-switched`, tool `sessionContext`, or a recent-task fallback. `node/worker.cjs` exposes a Node-compatible version of the Gitlane HTTP API (including write actions) backed by system `git`, returning the same response shapes as the Go kernel.
