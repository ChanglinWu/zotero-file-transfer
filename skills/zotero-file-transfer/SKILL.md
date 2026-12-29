---
name: zotero-file-transfer
description: 在两台电脑之间搬运 Zotero 附件的原文件：一台导出到网盘里的传输文件夹，另一台放回同一个附件（同一个附件 Key），不覆盖、不删除。通过“文件搬运”插件的四个 MCP 工具 transfer_status、transfer_export、transfer_import_plan、transfer_import_apply 操作。用户说“把 PDF 导出到网盘”“把文件搬到另一台电脑”“挂回 PDF”“文件搬运”“Zotero 文件传不过去”“附件没有文件”“export the attachments”“put the files back”时使用，也用于在一台新电脑（包括 Windows）上安装和首次验证这个插件。
---

# Zotero 文件搬运

“文件搬运”是一个 Zotero 插件（`file-transfer@changlinwu.zotero`）。它把附件的**原文件**导出到网盘里的一个文件夹，在另一台电脑上放回**同一个附件**。它补的是“有附件记录、没有文件”的情况，不是双向同步，也不是备份。

工具由 Claude Bridge for Zotero 插件提供（MCP 地址默认 `http://127.0.0.1:23119/claude-bridge/mcp`）。看不到 `transfer_` 开头的工具时，先做“安装和接通”。

这个文件在仓库 https://github.com/ChanglinWu/zotero-file-transfer 的 `skills/zotero-file-transfer/SKILL.md`，安装包在同一仓库的 `release/` 里。

## 不能做的事

1. **不删除、不移进回收站、不覆盖任何文件或条目**，也不用别的办法（脚本、命令行、资源管理器）替插件去做这些事。插件自己没有这些功能，这是有意的。
2. **不替用户选择或更改传输文件夹**，不改 Zotero 的设置。这些由用户在 Zotero 窗口里做。需要改设置时，把要改的项和值告诉用户，由用户改。
3. **不手工往 Zotero 的 `storage` 文件夹里放文件**，不改 `syncState`、同步摘要、同步时间，不直接改 `zotero.sqlite`。
4. **不撤回**。撤回只在 Zotero 的窗口里，由用户自己点。
5. 清单校验只证明传输没出错，证明不了 PDF 是对的那篇论文。已知错挂的附件必须排除（见下面“排除错挂的附件”）。
6. 不把题名、作者、本机路径、账户信息发到别处。
7. 工具报错、数量对不上、出现没见过的状态时，**停下来报告**，不要换办法绕过去。

## 安装和接通（每台电脑一次，需要用户动手的地方要明说）

1. **装插件**：仓库的 `release/` 里（以及 GitHub 的 Releases 页面）有打包好的 `zotero-file-transfer-<版本>.xpi`。0.2.1 起装过一次后 Zotero 会自动更新。请用户在 Zotero 里打开“工具 → 插件”，把这个文件拖进去。拖不动时，用 `scripts/install_via_run_javascript.js`：请用户打开“工具 → 开发者 → Run JavaScript”，勾上“Run as async function”，把脚本粘进去，把第一行的路径改成 xpi 的实际路径后运行。Windows 上路径用正斜杠，例如 `C:/Users/me/Downloads/zotero-file-transfer-0.1.0.xpi`。需要 Zotero 10。
2. **接通 AI 入口**：需要 Claude Bridge for Zotero **0.9.6 或更高**（在“工具 → 插件”里看版本；低于 0.9.6 请用户先更新）。0.9.6 起默认允许本插件，两个插件都装上后重新连接 MCP 即可。重连后仍看不到 `transfer_` 工具，说明这台电脑以前改过允许名单：请用户在“设置 → 高级 → 设置编辑器”里找到 `extensions.zotero-claude-bridge.extensions`，在原有内容后面加上 `,file-transfer@changlinwu.zotero`（原来是空的就只填这个 ID），再重连。
3. **选传输文件夹**：请用户打开 Zotero 的“工具 → 文件搬运…”，点“选择…”，选网盘里的一个专用文件夹（两台电脑选同一个；Windows 上 Google Drive 通常是 `G:\My Drive\...`）。建议在网盘客户端里把它设成“可离线使用”。
4. **确认**：调用 `transfer_status`。应当看到 `folder.registered: true`、`folder.reachable: true`、`account_known: true`、`ai_entry.connected: true`。
   - `account_known: false`：这个 Zotero 没登录过同步账户。请用户在“设置 → 同步”里登录并同步一次数据。两台电脑必须是同一个账户。
   - `folder.reachable: false`：网盘没挂上，或文件夹被移走了。

## 导出（在有文件的那台电脑上）

1. `transfer_status`，记下 `local` 里的数量。
2. `transfer_export`，先带 `dry_run: true`，把“会导出多少、多大、跳过了什么”告诉用户。
   - `scope: "pending_upload"`（默认）：Zotero 还没上传的文件。
   - `scope: "keys"` + `keys`：指定的附件 Key 或父条目 Key。
   - `scope: "all"`：所有有文件的 PDF 附件。
   - `exclude_keys`：要排除的附件 Key。
3. 数量合理再正式导出（去掉 `dry_run`）。超过 45 秒时 bridge 会返回一个 `job_id`，用 `get_job` 查，不要重复调用导出。
4. 报告：批次号（`设备编号/批次`）、文件数、体积、`skipped` 各项、`failed` 各项。
5. 提醒用户等网盘把这一批**传完**，再到另一台电脑上挂回。

以前导出过、之后没变的文件会自动跳过（`already_exported`），所以重复导出是安全的。

### 排除错挂的附件

回收站、带 `agent:wrong-file` 标签的附件、自己或父条目带 `no-agent` 标签的附件，工具总是自动排除。已知错挂但还没打标签的附件，把它们的附件 Key 放进 `exclude_keys`。不确定某个附件是否错挂时，先排除它并告诉用户。

## 挂回（在缺文件的那台电脑上）

1. 请用户先让**两台电脑**的 Zotero 各同步一次**数据**：先在导出的那台同步（把新条目送上服务器），再在本机同步（把附件记录取下来）。否则会出现 `no_record`。
2. `transfer_import_plan`。向用户报告 `counts` 和 `reasons`：
   - `ready` 可以挂回；`same` 本机已有同一个文件；`different` 本机有另一个版本（不动）；`no_record` 本机没有这条记录（先同步数据）；`waiting` 网盘还没把文件传到本机（稍后重新做计划）；`excluded` 被排除；`skipped` 跳过（看 `reason`）。
   - 用 `plan_id` + `state` 再调一次可以翻看某一类的明细。
3. `transfer_import_apply`，带 `plan_id`。通常返回 `state: "waiting_for_user"`：Zotero 弹出了窗口，**请用户在窗口里点“允许”**。告诉用户，然后用同一个 `plan_id` 再调用，直到 `state: "done"`。重复调用不会重做。
4. 报告 `placed`/`of`、`results`、`reasons`、`journal`（日志文件位置）。
5. 有 `waiting` 的，等网盘传完后重新做计划再来一次。

`transfer_status` 里的 `no_overwrite_check: "not_run_yet…"` 是正常的：自检在第一次挂回开始时自动运行，事先不用做任何事，也不妨碍调用 `transfer_import_apply`。

只有 `ready` 的文件会被放进去，而且只放到没有文件的位置。计划 60 分钟过期，Zotero 重启后计划作废，重新做计划即可。

## 在一台新电脑上第一次使用（Windows 尤其要做）

这个插件只在 macOS 上实测过。Windows 上的路径处理只做过离线测试，Windows 的“不覆盖改名”（`MoveFileExW`）没有在实机上跑过。所以：

1. **先导出，少量开始**。导出只读 Zotero 的文件、只写传输文件夹，不改文库。第一次用 `scope: "keys"` 导出 3–5 个附件，然后核对：
   - 传输文件夹里出现了 `<设备编号>/<批次>/`，里面有 `files/`、`manifest.jsonl`、`COMPLETE`；
   - `files/` 里是 `<附件Key>.pdf`，数量与返回的 `exported` 相同，每个都能正常打开；
   - `manifest.jsonl` 里每行的 `size` 与对应文件的大小相同；清单里没有题名和本机路径。
   这几项都对，再扩大范围。
2. **第一次挂回也先小批**：`transfer_import_plan` 时用 `batches` 只指定一个小批次。挂回前插件会自动做一次“不覆盖改名”的自检（在 Zotero 数据目录的 `file-transfer/selftest/` 里用两个小文件试），不通过就拒绝执行并报 `自检没有通过`。挂回后核对：`placed` 等于预期；在 Zotero 里打开其中两三个 PDF；`transfer_import_plan` 再做一次，这些附件应当变成 `same`。
3. 把以下内容报告给用户（它们要带回给写这个插件的人）：Windows 版本、Zotero 版本、传输文件夹的路径形式（盘符还是别的）、`transfer_status` 的完整结果、每一步的返回值、任何报错的原文。

## 自动挂回

用户可以在 Zotero 的“工具 → 文件搬运…”窗口里勾上“另一台电脑的新批次到了就自动挂回”。`transfer_status` 的 `auto_import` 显示它是否打开（`enabled`）、上次放进去多少（`last.placed`）、还有多少在等（`last.still_open`）、是否因故障停下（`stopped_because`）。

- 这个开关没有对应的工具，只能由用户改。不要试图用别的办法改它。
- 它打开时，导出之后不必再发起挂回：另一台电脑会在 10 分钟内或下次 Zotero 同步后自己放进去。可以隔一会儿用 `transfer_status` 或 `transfer_import_plan` 看结果（应当变成 `same`）。
- `stopped_because` 有值时，把原文报告给用户。

## 出问题时

| 现象 | 处理 |
|---|---|
| 看不到 `transfer_` 工具 | 先重连 MCP；还没有就做“安装和接通”第 2 步 |
| `还没有登记传输文件夹` | 请用户在“工具 → 文件搬运…”里选择 |
| `还没有登录过同步账户` | 请用户登录 Zotero 同步并同步一次数据 |
| `另一个任务还在进行` | 等它结束；不要重复发起 |
| `Zotero 正在同步` | 等同步结束再挂回 |
| `read-only mode` | bridge 开着只读模式；请用户决定是否关掉 |
| `skipped` 的原因是 `sync_state_to_download` | 插件版本低于 0.1.1。请用户装 `release/` 里的新版 |
| `skipped` 的原因是 `server_expects_another_file` | Zotero 服务器记录的文件与这一份不同。不动，报告附件 Key |
| `status` 里有 `interrupted` | 上次有操作中途停了。原样报告给用户，不要自己处理那些文件 |
| `failed` 里有 `checksum_differs` | 网盘里的文件与清单不符。不要重试覆盖；报告批次号和附件 Key |
| `staging_leftovers` 大于 0 | 暂存区有没用上的副本。只报告；清理由用户决定 |
| 批次 `state` 是 `waiting` 或 `incomplete` | 网盘还没传完，或导出被中断。稍后再看；长时间不变就报告 |
| 批次 `state` 是 `bad` | 清单与标记不符。不使用这个批次，报告 |

## 要告诉用户的风险

- 挂回之后，开着文件同步（WebDAV）的电脑会把这些文件当成“待上传”，内容相同也不保证不进冲突处理。
- 传输文件夹里的批次不会自动清理；Zotero 数据目录下 `file-transfer/` 里的日志、暂存和撤回文件也不会。
