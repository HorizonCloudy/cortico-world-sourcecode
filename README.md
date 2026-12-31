# cortico-world-sourcecode

重建的 Coopanion 源码仓库管理扩展（WorldDefinition, `cortico.api = 6`）。默认只读，写入需显式开启并二次确认；完整支持 `git` / `gh` 命令并按风险分级。

## 安装

```bash
git clone https://github.com/HorizonCloudy/cortico-world-sourcecode.git
cd cortico-world-sourcecode
```

1. Coopanion WebUI → 扩展 → 从本地路径安装 → 填入克隆下来的目录绝对路径 → 重启 Coopanion。
2. 启用 World：设置 `worlds.cortico-world-sourcecode.enabled = true`（默认 `false`）。
3. 根目录默认 `E:\sourcecode`，与旧 `config.json` 的 `rootsText` 一致；旧配置段可直接复用。
4. 面板产物已随包提供：`web/panel.js`、`web/panel.css`（`cortico.webUiClient` / `webUiStyle`）。若已安装旧版且报「缺少面板构建产物」，因 `node_modules/cortico-world-sourcecode` 是指向本目录的符号链接，补齐文件后重启 Coopanion 即可，无需重装。

运行中的 Coopanion 与 `config.json` 未由本目录自动改动。

## 权限模型（默认禁止写入）

| 配置项 | 默认 | 作用 |
| --- | --- | --- |
| `allowWrite` | `false` | 克隆、写入文件、更新仓库、批量同步、git/gh 写命令的总开关 |
| `allowDestructive` | `false` | 删除仓库、`reset --hard`、`push --force`、`clean`、`gh repo delete` 等 |
| `allowAutoWrite` | `false` | `sourcecode_sync` 批量写入 |
| `autoReconcile` | `true` | 挂载时只读扫描仓库，不执行写入 |

- 所有写操作同时要求 `confirm: true`。
- 旧配置键 `allowWriteCommands` / `allowDestructiveCommands` 即使为 `true` 也不再授权，避免旧配置意外开放写入。
- 删除仓库采用隔离移动至 `<root>\.sourcecode-trash\<时间戳>-<名称>`，不做永久删除。

## 工具

| 工具 | 权限 | 用途 |
| --- | --- | --- |
| `sourcecode_list` | 只读 | 列出仓库，支持 `limit` / `offset` 分页；`includeDirs=true` 同时列出非 git 顶层目录 |
| `sourcecode_inspect` | 只读 | 查看仓库信息、git status、文件树 |
| `sourcecode_read` | 只读 | 读取文本文件（默认上限 256 KiB）；拒绝二进制文件，疑似密钥/凭据文件附 `sensitive` 与 `warning` |
| `sourcecode_policy` | 只读 | 查看当前策略与根目录 |
| `sourcecode_write` | 写 | 写入/覆盖文本文件 |
| `sourcecode_clone` | 写 | 克隆远程仓库到根目录直接子目录 |
| `sourcecode_update` | 写 | 更新单个仓库（fetch + `merge --ff-only`，dirty 跳过） |
| `sourcecode_sync` | 写 | 批量自动更新仓库（默认每批 50 个，可用 limit 分批），跳过 dirty，支持中断 |
| `sourcecode_delete` | 破坏性 | 隔离删除仓库 |
| `git_run` | 分级 | 任意 git 命令，参数数组传递，不经过 shell |
| `gh_run` | 分级 | 任意 gh 命令，参数数组传递，不经过 shell |

## 安全边界

- `rootsText` 标有 `'x-hot': true`，热改根目录后立即生效，无需重启。
- 路径解析限制在 `rootsText` 内，拒绝 `..` 逃逸、绝对路径越界与符号链接逃逸；根目录通过 junction / 符号链接访问时，克隆与隔离删除的边界判断按 realpath 处理，不会误判。
- `git_run` / `gh_run` 禁止 `-c`、`--git-dir`、`--work-tree`、`-C`、`--global`、`--system`、`--exec`、`-o` / `--output` / `--ext-diff`、`core.hooksPath` / `filter.*` / `alias.*` 等绕过参数；写类命令额外拒绝根目录外绝对路径。`git_run` / `gh_run` / `clone` / `update` / `sync` 支持 `interruptible` 中断（跟随宿主 `ctx.signal` 终止子进程）。
- `git clone` / `git init` 必须走 `sourcecode_clone`，以便校验远程地址与落地目录。
- 输出截断至 8000 字符，避免工具回执过长告警。

## 手动自动同步（可选）

扩展的 `sourcecode_sync` 是批量自动更新（默认每批 50 个、跳过 dirty 仓库、仅 `merge --ff-only`）。若需要系统计划任务定时执行，也可以用你自己的只快进脚本（例如扫描根目录并对干净仓库执行 `git merge --ff-only`），无需额外配置。

## 测试

```bash
cd <扩展目录>
node --test tests/*.test.ts
```

16 项测试覆盖正常路径、默认拒绝、显式授权、路径越界/符号链接/危险参数、错误输入、批量同步跳过 dirty，以及 Review 修复回归（S1–S4 与 A1–A6 全部条目，含面板中英文与 DOM 挂载验证）。
