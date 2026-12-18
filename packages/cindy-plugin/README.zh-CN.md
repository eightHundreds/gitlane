# @gitlane/cindy-plugin

一个 [Cindy](https://github.com/makecindy/cindy) 插件，把 Gitlane 原有的提交图界面带到 Cindy 当前任务的右侧栏页签。

## 界面

页签直接嵌入 `packages/gitlane/ui` 的原始 Svelte 界面，不另做一套轻量 UI：提交图、分支/标签/远程/stash 引用、搜索、提交详情、文件列表/文件树、Monaco 文件 diff、右键菜单和 Git 写操作都沿用 Gitlane 原有交互。

Cindy 适配只做这几件事：

- **复用原始界面** — `ui/` 由 Vite 从 `packages/gitlane/ui` 构建，入口是 `ui-src/index.html` 和 `ui-src/main.ts`。
- **跟随 Cindy 主题** — `ui-src/cindy.css` 把 Gitlane 的 CSS 变量映射到 Cindy 页签注入的 `--panel-bg`、`--surface`、`--text-primary`、`--border-default` 等变量；明暗由宿主控制，因此隐藏了页签内多余的主题切换按钮。
- **跟随 Cindy 语言** — 页签通过 `/app-context` 读取宿主语言；宿主切换语言时通过 `BroadcastChannel` 通知页签并重新加载。
- **按任务自动检测工作区** — 不需要选择文件夹或输入路径。任务页通过 URL 的 `session` 参数标识所在任务，`main.js` 按任务解析工作区，也接受 `did-session-switched` 和 `sessionContext` 更新；每个任务各自显示自己的本机 Git 仓库；同时声明了右侧栏全局面板，出现在右侧栏「+ 添加标签」的插件列表里，并跟随当前任务切换工作区。
- **按需打开** — 右侧栏「+ 添加标签」里可选择 Gitlane 面板，也可在任务标题栏点击 Gitlane 或从任务菜单打开当前任务的页签；重复点击会聚焦已有页签。
- **页签桥接** — `ui/bridge.js` 通过 `BroadcastChannel` 把原界面的同源 `/api/*` 请求转给 `main.js`，带 `/wake` 唤醒、按 `reqId` 重发、去重和响应缓存；Monaco 从包内的 `/ui/monaco/` 加载，不依赖外网 CDN。

## 后端

协议契约统一维护在 [`packages/gitlane-protocol`](../gitlane-protocol/README.md) 的 `protocol.json` 中；`npm test --workspace=@gitlane/protocol` 会校验 Go 内核与这里的 Node 实现的路由、动作和响应结构一致。

`node/worker.cjs` 直接调用系统 `git`，实现原 Gitlane HTTP API 的兼容层（`/api/commits`、`/api/details`、`/api/compare`、`/api/tag`、`/api/file`、`/api/diff`、`/api/action`），不会启动本地 HTTP 服务，也不打包 Go 二进制。原界面中的分支、标签、stash、合并、变基、cherry-pick、reset、fetch/pull/push 等操作由 `node/actions.cjs` 执行。

```
Cindy 任务侧边栏页签（原始 Gitlane Svelte UI，ui/index.html）
        │  BroadcastChannel + /wake + reqId 重试
        ▼
main.js（任务工作区解析、语言、工具调用、页签桥接）
        │  cindy.node.request（JSON-RPC stdio）
        ▼
node/worker.cjs ──► 系统 git CLI
```

## AI 工具

`gitlane_overview` 返回当前任务工作区（或传入的 `repoPath`）的仓库状态、分支和最近提交。

## 构建与打包

`ui/` 是构建产物（已加入根 `.gitignore`），安装前先构建：

```bash
npm run build --workspace=@gitlane/cindy-plugin
```

然后在 Cindy 中用 `ghost_forge_install({ dir: "packages/cindy-plugin" })` 打包并原位更新本地插件，或用 `ghost_forge_pack` 只生成 `.cindy` 包。

## 开发

```bash
npm test --workspace=@gitlane/cindy-plugin
```

测试会先构建页签页面，再覆盖提交图布局、Node worker 的 Git API 与写操作、清单/语言文件、`main.js` 桥接逻辑，以及用 Chromium 加载真实构建产物验证原始界面、Cindy 主题变量、Monaco diff、错误重试、空态和工作区切换。
