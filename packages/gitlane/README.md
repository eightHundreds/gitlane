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

## Homebrew

```bash
brew tap eightHundreds/gitlane
brew trust eightHundreds/gitlane   # Homebrew 7+
brew install --cask gitlane        # macOS 预编译二进制，无需 Xcode/CLT
```

Homebrew 安装的是原生二进制（不用 Node 运行），自带 UI；Monaco 编辑器从 jsDelivr CDN 加载，首次打开 diff 需要联网。
Linux 或已更新 Command Line Tools 的 macOS 可用 `brew install gitlane`。
formula 位于 [`eightHundreds/homebrew-gitlane`](https://github.com/eightHundreds/homebrew-gitlane)。

默认打开 `http://127.0.0.1:3840/`。常用参数：

```
gitlane <repo-path> [--port 3840] [--host 127.0.0.1] [--no-open] [--idle-timeout 30m]
```

`--idle-timeout` exits after that long without an HTTP request; omit it (or use
`0s`) to keep the server running until `SIGTERM`.

## 程序化调用

后端是原生 Go 二进制，宿主程序通过子进程调用，而不是 `import`：

```bash
gitlane --json --no-open --port 0 /path/to/repo
# {"url":"http://127.0.0.1:52341/","host":"127.0.0.1","port":52341,"repo":"…","csrfToken":"…"}
```

`--resolve <path>` 输出仓库顶层路径，`--info <path>` 输出仓库状态 JSON。收到
`SIGTERM` 即退出；传入 `--idle-timeout 30m` 后，无请求满 30 分钟也会退出。

## 开发

本仓库是 npm workspaces monorepo，本包位于 `packages/gitlane`：

```bash
git clone https://github.com/eightHundreds/gitlane.git
cd gitlane
npm install                 # 在仓库根目录安装所有 workspace
npm run build               # 或 npm run build --workspace=packages/gitlane
packages/gitlane/bin/gitlane /path/to/repo
```

从源码构建需要 Go 1.22+。发布到 npm 的主包只带轻量启动器，各平台原生二进制拆成
`gitlane-<platform>-<arch>` 可选依赖包（构建 `npm run build:all` 输出到仓库根的
`platforms/`）；macOS 也可用下列 Homebrew 方式安装。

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
- 右键提交 / 分支 / 远程 / 标签 / Stash / Uncommitted（以及工具栏当前分支名）：重命名分支、checkout、branch、merge、rebase、reset、stash、push/fetch/pull 等
- 工具栏：分支过滤、Remotes/Stashes、Fetch、Find、Load More、亮/暗主题（跟随系统，可手动切换）
- 界面语言：English / 简体中文，首次按浏览器语言自动选择，切换后记在本机
- 键盘：Ctrl/Cmd+F 查找，Ctrl/Cmd+R 刷新，Ctrl/Cmd+H 滚到 HEAD，方向键换详情，Esc 关闭

## 发版

`packages/gitlane/package.json` 的 `version` 必须和 git tag 一致，例如 `1.3.1` 对应 `v1.3.1`。推送 tag 后，GitHub Actions 会跑测试、发布 `gitlane-*` 平台包和 `gitlane` 主包、创建 GitHub Release，并更新 `eightHundreds/homebrew-gitlane` 里的 formula / cask。

```bash
npm version patch --workspace=packages/gitlane   # 或 minor / major
git push origin main --follow-tags
```

`npm version patch --workspace=packages/gitlane` 会触发 `postversion`，把 `platforms/*`
的版本和主包的 `optionalDependencies` 同步到新版本。

仓库需要配置两个 secret：

- `NPM_TOKEN`：在 [npm Access Tokens](https://www.npmjs.com/settings/~/tokens) 生成 **Automation** 类型，用于发布 `gitlane-*` 平台包；主包 `gitlane` 使用 npm trusted publishing。
- `HOMEBREW_TAP_TOKEN`（可选）：有 `eightHundreds/homebrew-gitlane` 写权限的 token，用于发布后自动更新 Homebrew formula / cask；不配置该 secret 时该步骤会跳过。

## 许可

MIT。见 [LICENSE](LICENSE)。
