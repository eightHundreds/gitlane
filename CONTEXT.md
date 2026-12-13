# Gitlane domain

**File-change tree** — the grouped view of a commit’s (or compare’s) `FileChange` list: folders, basenames, rename labels (`old → new`), and depth. The module interface is `buildFileChangeTree`; HTML for the details pane is an adapter over those nodes.

**Uncommitted node** — the working-tree row (`hash` `*`) prepended when the worktree is dirty.

**Stash base** — the commit a stash was created from; stash rows sit immediately above that base in the newest-first list.

**Commit graph** — newest-first commits plus lane layout (`vertices`, `branches`) served to the UI. The module interface is `assembleCommitGraph` (stash insert, ref attach, lanes); `getCommits` is the git subprocess adapter.

**Embed mode** — the UI mounted with `?embed=alma` (Alma's right-hand sidebar) and an optional `?theme=dark|light`. It marks `<html data-embed="alma">`, fits the commit table to the sidebar width instead of scrolling it sideways, and drops the Date/Author/Commit columns as the viewport narrows. The URL theme overrides the initial paint only; the toolbar toggle wins from then on.

**Plugin activation** — Alma imports `manifest.main` (`dist/main.js`) and calls `activate(context)`. Commands are registered with short names (`open`) because Alma prefixes them with the plugin id (`gitlane-sidebar.open`); `context.tools.register` gets an unprefixed tool id plus a `zod` schema. `activate` returns `{ dispose() }`, which must await `stopAll()` so Alma's deactivation timeout never fires.

**Embedded server** — `GitlaneServerManager` owns one `listenGitGraph` server per resolved git root. A fixed `gitlane.port` serves one repo at a time (the previous server is stopped before rebinding); `port: 0` keeps a server per repo. Sidebar navigation goes through Alma's local REST API (`POST /api/iab/navigate`, `POST /api/iab/reload`).
