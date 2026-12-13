# Gitlane

本地 Git 提交图：在浏览器里看彩色泳道、提交详情和文件 diff，不依赖 VS Code。

绑定一个仓库、起一个 HTTP 服务即可。写入操作走 CSRF 保护的 `POST /api/action`。

![Gitlane 使用演示：浏览提交图、展开详情、左右 diff、右键分支](https://raw.githubusercontent.com/eightHundreds/gitlane/main/docs/demo.gif)

## 安装

```bash
npm install -g gitlane
gitlane /path/to/repo
```

或不安装，直接跑：

```bash
npx gitlane /path/to/repo
```

默认打开 `http://127.0.0.1:3840/`。常用参数：

```
gitlane <repo-path> [--port 3840] [--host 127.0.0.1] [--no-open]
```

## 程序化调用

除了 CLI，`gitlane` 也是可嵌入的库：

```js
import { listenGitGraph, resolveRepo, getCommits, UNCOMMITTED } from 'gitlane';

const repo = await resolveRepo(process.cwd());
const { server, url, csrfToken } = await listenGitGraph({ repo, host: '127.0.0.1', port: 0 });
console.log(`Gitlane: ${url}`);
```

导出：`createGitGraphServer`、`listenGitGraph`、`formatListenUrl`、`monacoMinDir`、`mutationAllowed`、
`allowedWriteOrigins`、`MAX_WRITE_BODY`、`resolveRepo`、`getRepoInfo`、`getCommits`、`getCommitDetails`、
`getCommitComparison`、`getFileAtRevision`、`getFileDiffSides`、`getTagDetails`、`UNCOMMITTED`、`GitError`，
以及 `Commit` / `CommitDetails` / `GraphLayout` 等类型。子路径导出：`gitlane/server`、`gitlane/git`、`gitlane/cli`。

## 开发

本仓库是 npm workspaces monorepo，本包位于 `packages/gitlane`：

```bash
git clone https://github.com/eightHundreds/gitlane.git
cd gitlane
npm install                 # 在仓库根目录安装所有 workspace
npm run build               # 或 npm run build --workspace=packages/gitlane
node packages/gitlane/dist/cli.js /path/to/repo
```

```bash
npm test                    # 或 npm test --workspace=packages/gitlane
```

## 界面

- 彩色泳道图 + 提交表（hash / 作者 / 日期 / 说明，带本地分支、远程分支、标签）
- 工作区有改动时显示 Uncommitted Changes 节点
- 单击提交：在该行下方展开详情与变更文件
- Ctrl/Cmd+单击第二个提交：比较
- 单击文件：从底部滑出 Monaco 左右 diff，可全屏
- 变更文件支持 Tree / List，偏好会记在本机
- 右键提交 / 分支 / 远程 / 标签 / Stash / Uncommitted：checkout、branch、merge、rebase、reset、stash、push/fetch/pull 等
- 工具栏：分支过滤、Remotes/Stashes、Fetch、Find、Load More、亮/暗主题（跟随系统，可手动切换）
- 界面语言：English / 简体中文，首次按浏览器语言自动选择，切换后记在本机
- 键盘：Ctrl/Cmd+F 查找，Ctrl/Cmd+R 刷新，Ctrl/Cmd+H 滚到 HEAD，方向键换详情，Esc 关闭

## 发版

`packages/gitlane/package.json` 的 `version` 必须和 git tag 一致，例如 `1.2.1` 对应 `v1.2.1`。推送 tag 后，GitHub Actions 会跑测试、以 `npm publish --workspace=packages/gitlane` 发布 npm，并创建 GitHub Release。

```bash
npm version patch --workspace=packages/gitlane   # 或 minor / major
git push origin main --follow-tags
```

仓库需要配置 secret `NPM_TOKEN`：在 [npm Access Tokens](https://www.npmjs.com/settings/~/tokens) 生成 **Automation** 类型（不要用 Publish，那种会要求 OTP，GitHub Actions 过不了）。

## 许可

MIT。见 [LICENSE](LICENSE)。
