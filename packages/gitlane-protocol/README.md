# @gitlane/protocol

Gitlane UI 与后端之间的规范 HTTP API 契约。

这不是运行时依赖包，而是协议层：go 内核（`packages/gitlane`）、Web UI（`packages/gitlane/ui`）和 Cindy 的 Node 兼容实现（`packages/cindy-plugin/node`）都以 `protocol.json` 为准。改动协议时，先改这里，再同时更新双方实现和测试。

## 约定

- 所有接口使用 `/api/` 前缀；错误响应为 `{ "error": "消息" }`。
- 工作区未提交节点使用哨兵 hash `*`。
- 默认提交数量为 `300`，每次“加载更多”增加 `300`。
- JSON 字段使用 camelCase；可空字段使用 `null`。
- `GET` 接口只读；所有写操作统一走 `POST /api/action`，请求体为 `{ "action": "...", ...参数 }`，成功返回 `RepoInfo`。
- Cindy 面板通过同源桥接访问相同路径，桥接侧的错误会携带 `cindyBridgeCodes` 中的机器可读 code；错误消息可以本地化。

## 路由

| 方法 | 路径 | 查询/请求 | 响应 |
| --- | --- | --- | --- |
| GET | `/api/health` | — | `HealthResponse`：`ok`, `vscode`, `repo`, `head`, `branch`, `detached`, `uncommitted` |
| GET | `/api/commits` | `max`, `branches`, `remotes`, `stashes`, `tags` | `CommitsResponse`：`repo`, `head`, `branch`, `detached`, `maxCommits`, `moreCommitsAvailable`, `branches`, `remotes`, `commits`, `layout` |
| GET | `/api/details` | `hash` | `CommitDetails`：提交元信息、`parents`、`body`、`fileChanges`、`fromHash`、`toHash` |
| GET | `/api/compare` | `from`, `to` | `Comparison`：`fromHash`, `toHash`, `fileChanges` |
| GET | `/api/tag` | `name` | `TagDetails`：`name`, `annotated`, `tagHash`, `commitHash`, `tagger`, `email`, `date`, `message` |
| GET | `/api/file` | `rev`, `path` | `FileAtRevision`：`rev`, `path`, `content`；`rev` 为空或 `*` 时读取工作区文件 |
| GET | `/api/diff` | `status`, `from`, `to`, `oldPath`, `newPath`, `path` | `DiffSides`：`left`, `right`（各含 `rev`, `path`, `content`）, `status` |
| POST | `/api/action` | `action` + 动作参数 | `RepoInfo`：`repo`, `head`, `branch`, `detached`, `uncommitted` |

`/api/commits` 的布尔查询参数使用字符串 `0` 表示关闭，其余值表示开启。`FileChange` 字段为 `oldFilePath`, `newFilePath`, `type`, `additions`, `deletions`。`Commit` 字段为 `hash`, `parents`, `author`, `email`, `date`, `message`, `heads`, `tags`, `remotes`, `stash`，工作区行额外带 `uncommittedCount`。

## 写操作

`protocol.json` 的 `actions` 列出所有 `POST /api/action` 动作名和参数。当前动作包括：checkout、createBranch、deleteBranch、renameBranch、merge、rebase、reset、cherryPick、revert、dropCommit、addTag、deleteTag、pushTag、pushBranch、fetch、pull、deleteRemoteBranch、fetchIntoLocal、stash、stashApply、stashPop、stashDrop、stashBranch、clean、resetUncommitted。

## 校验

`npm test --workspace=@gitlane/protocol` 会扫描 Go 内核和 Cindy Node 实现的源码，确保路由、动作和哨兵常量都与 `protocol.json` 一致；任何一方新增或改名接口时测试会失败，提醒同步协议和另一方实现。
