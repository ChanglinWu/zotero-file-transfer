# 文件搬运插件：设计说明

设计经过一轮独立评审。评审指出、并已在本机 Zotero 10.0.11 源码里核对过的几点：bridge 的 `no-agent` 集合不传给扩展工具，所以本插件自己实现同样的排除；Zotero 的 `createDirectoryForItem()` 会先删掉整个附件文件夹再建，所以不能用它；`IOUtils.move` 的 `noOverwrite` 是“先查后搬”，不是原子操作，所以改用下面 3.5 的系统调用，并用测试验证。

## 1. 定位
按需搬运、补齐缺失的**原件**：同一个附件 Key，同一个文件。不是双向同步，不是备份，不保证以后 WebDAV 不冲突。

## 2. 形态
- 独立插件，仓库 `zotero-file-transfer`，ID `file-transfer@changlinwu.zotero`，MIT，bootstrap 型，无构建步骤。只承诺 Zotero 10（本机 10.0.11 测过）；更早的版本没测，清单里最低版本写 10.0。
- **手动**：“工具”菜单里一项「文件搬运…」，打开一个窗口，里面有：传输文件夹（选择）、本机盘点、导出、挂回（先预览后确认）、上次结果、撤回上次挂回。
- **AI**：启动时登记到 `Zotero.ClaudeBridgeExtensions`（Map 不存在才新建，不覆盖别人的登记；卸载时注销）。没装 bridge、或 bridge 的允许名单里没有本插件时，菜单照常能用，窗口里显示“AI 入口：未接通”。
- 两个入口共用同一套核心函数。
- 第一版只做：个人文库；存储型 PDF 附件。群组库、网页快照、EPUB 等不做。

## 3. 核心规则

### 3.1 不删除
插件代码里**没有任何删除文件或条目的调用**（测试里用搜索源码来检查）。失败的中间文件留在原处：导出没写完的批次没有 `COMPLETE`，读取时忽略；挂回时没通过校验的暂存文件留在 `staging/`，盘点时报告数量。清理由用户自己在访达/资源管理器里做。

### 3.2 身份和范围
- 库身份 = `Zotero.Users.getCurrentUserID()`，清单里写成 `u<编号>`。取不到（这个 Zotero 从没登录过同步）就拒绝导出和挂回。没有任何参数、隐藏设置或环境变量能绕过。测试时在测试 profile 里用 Zotero 自己的接口写入一个假编号。
- 设备编号：首次运行生成的 8 位随机十六进制，存 pref `extensions.file-transfer.device`。
- 传输文件夹：pref `extensions.file-transfer.folder`，只能在窗口里用文件夹选择框设置。MCP 工具没有设置它的参数。所有读写都限制在这个文件夹和 `<Zotero 数据目录>/file-transfer/` 内；清单里的文件名只接受 `<8位Key>.pdf` 这种形式，拒绝路径分隔符、`..`、绝对路径、符号链接。
- 排除（MCP 入口固定生效，调用者关不掉）：附件或其父条目带 `no-agent` 的；附件带 `agent:wrong-file` 的；回收站里的。导出和挂回都查，挂回执行前再查一次。手动入口：`agent:wrong-file` 和回收站同样排除；`no-agent` 不排除（那是给 agent 的限制，不是给用户的）。MCP 另可传 `exclude_keys` 名单。

### 3.3 批次
```
<传输文件夹>/<设备编号>/<UTC时间>-<4位随机>/
    files/<附件Key>.pdf
    manifest.jsonl      每行一个附件
    COMPLETE            最后写：清单的 SHA-256、文件数、总字节
```
- 清单字段：`akey, parentKey, library, filename, size, sha256, md5, mtimeMs, contentType`。没有题名、作者、分类、设备名、本机路径。
- 批次写完不再改。文件先写成 `.partial`，校验后改名。
- `COMPLETE` 只说明导出端写完了。网盘可能先传到标记、后传到 PDF：缺文件或读不动时报“等待传输”，下次再试，不算损坏。
- 校验只能发现传输出错，防不了有人同时改清单和文件；传输文件夹必须是用户自己的专用文件夹。

### 3.4 导出
范围：`pending_upload`（本机 syncState 为待上传/强制上传）、`all`、`keys`（附件 Key 或父条目 Key）；手动入口另有“选中的条目”。默认跳过本设备以前的批次里已经导出过、大小和 mtime 都没变的附件。
每个文件：记下源文件大小和 mtime → 复制成 `.partial` → 分块读副本算 SHA-256 和 MD5 → 再查源文件大小和 mtime 没变 → 改名 → 写清单行。单个失败记入结果，不影响其余。只读 Zotero 的 storage，不改库。

### 3.5 挂回
**判定**（全部满足才算“可挂回”）：
- 清单的库身份与本机相同；本机有同 Key 的附件记录，是存储型 PDF，不在回收站，没被 3.2 排除；
- 父条目 Key、文件名与清单一致；
- 本机目标文件不存在；
- syncState 是 2（已同步）或 1（待下载）。0 待上传、3 强制上传、4 强制下载、5 冲突都跳过并单列。0.1.0 连 1 也跳过；实际使用中发现，另一台电脑导出的文件在本机常常正是 1（服务器的条目数据里有文件的 mtime，Zotero 就标成待下载，而文件一直没到）。0.1.1 起放开：文件放到位、mtime 恢复后，Zotero 自己的下载步骤发现本地文件的修改时间与远端一致就跳过下载（`webdav.js` 的 `downloadFile`），远端没有文件时则直接标成已同步；
- Zotero 的同步缓存里若记着服务器给这个附件的 md5，须等于清单的 md5；
- 本机记录若有同步 hash，须等于清单的 md5；
- 附件文件夹可以不存在（会新建，不调用 `createDirectoryForItem`）；存在时里面只能有 Zotero 已知的缓存文件（按名单逐个认，不是凡 `.zotero-` 开头都放行），有别的文件、子文件夹、符号链接就跳过；
- 同一 Key 在各批次里的 SHA-256 只有一个值，否则报“批次之间不一致”，不自动选。

其余分类：已一致（本机文件与清单摘要相同）、版本不同（本机有文件但不同，不动）、本机无此记录（先同步条目数据）、等待传输、被排除。

**步骤**（逐个文件）：
1. 从网盘复制到 `<数据目录>/file-transfer/staging/<计划号>/`（带超时；超时算“等待传输”）；
2. 在暂存区校验大小、SHA-256、MD5、文件头 `%PDF`，并把 mtime 设成清单里的值；
3. 把这一项以 `prepared` 写进日志并落盘；写不进去就不继续；
4. 再查一遍判定条件，并确认 Zotero 此刻没有在同步；
5. **原子、不覆盖地改名到目标**：通过系统调用——macOS `renamex_np(RENAME_EXCL)`，Windows `MoveFileExW`（不带“替换已有文件”），Linux `renameat2(RENAME_NOREPLACE)`。目标已存在时系统直接拒绝，没有“先查后搬”的空档。系统不提供或跨卷时**拒绝执行，不退回到普通移动**；
6. 日志记 `committed`；重新读目标算 SHA-256，核对后记 `verified`；
7. `await item.fileExists()` 刷新 Zotero 的缓存，对附件和父条目发 `redraw` 通知。
不改 `syncState`、`storageHash`、`storageModTime`。

### 3.6 计划
`import_plan` 生成计划号，计划绑定库身份、传输文件夹、各批次清单摘要、附件名单。60 分钟过期。同一计划重复执行时返回原结果或“正在执行”，不重做。

### 3.7 日志和中断
`<数据目录>/file-transfer/journal/<计划号>.jsonl`，状态：`prepared → committed → verified`，另有 `withdrawn`、`uncertain`。启动后发现停在 `prepared` 或 `committed` 的项，一律标成“上次中断，无法确认”，在盘点里报告，**不自动认领、不自动续做**。每项记录：附件 Key、批次、目标路径、摘要、大小、mtime、当时的 syncState/同步 hash/同步 mtime（只读）。

### 3.8 撤回（只在窗口里，由用户点）
把上次挂回放进去的文件移到 `<数据目录>/file-transfer/withdrawn/<计划号>/<附件Key>/`，永久保留。每个文件都满足以下条件才移：日志状态是 `verified`；路径没变；大小、mtime、SHA-256 与日志相同；附件记录的同步 hash、同步 mtime 与挂回时相同，syncState 没变或只是变成了“待上传”（待上传只说明 Zotero 注意到了这个文件；hash 或 mtime 变了说明它之后上传或下载过，归属说不清）。不满足就不动并说明原因。撤回前先写日志。同样用不覆盖的改名。已被 Zotero 传到远端的撤不回，窗口里会提示。

### 3.8a 自动挂回（0.2.0，默认关闭）
用户在窗口里打开。触发：每 10 分钟的定时器、启动后一分钟、Zotero 的 `sync` `finish` 通知。每次只做轻量扫描（文件夹名和 `COMPLETE`）；只有出现别的设备的新批次（按批次号和清单摘要记在 `auto.json` 的 `seen` 里），或 `open` 里还有没到的附件（`waiting`、`no_record`、没轮到的）时，才只对这些附件做计划并执行“可挂回”的，走与手动相同的 `plan` → `apply`。其余状态视为定论，不再自动重看。致命错误（自检、日志、不支持改名）使自动挂回停到下次启动。开关只在窗口里，没有 MCP 工具。

### 3.9 并发
插件内一把锁，同一时间只跑一个导出、挂回或撤回。挂回开始前和每个文件提交前都查 `Zotero.Sync.Runner.syncInProgress`，在同步就停。

## 4. MCP 工具
| 工具 | write | readOnly | 作用 |
|---|---|---|---|
| `transfer_status` | 否 | 是 | 文件夹是否登记、可达；本机 PDF 附件：有文件 / 无文件 / 待上传 的数量和体积；文件夹里各设备各批次的文件数（只读清单，不算摘要）；上次中断的项；暂存区遗留数 |
| `transfer_export` | 是 | 否 | 范围 `pending_upload` / `all` / `keys`；`exclude_keys`；`dry_run`。返回批次号、文件数、体积、跳过原因的汇总 |
| `transfer_import_plan` | 否 | 是 | 读全部或指定批次，返回计划号和各分类计数；明细分页 |
| `transfer_import_apply` | 是 | 否 | 按计划号执行，返回汇总和日志位置；明细分页 |

- 没有撤回、清理、删除、改设置的工具。
- 结果只给汇总 + 分页明细（bridge 会截断超过 20 万字符的结果）。超过 45 秒由 bridge 现有的 job 机制接管。
- bridge 处于只读模式时，两个写工具被 bridge 拒绝。
- **AI 调用挂回时默认要用户在 Zotero 里点一次“允许”**（弹出本插件窗口显示这份计划）。窗口里有一个默认关着的开关“AI 挂回不用再问我”。导出只写传输文件夹，不用确认。

## 5. 与 Claude Bridge 的关系
1. bridge 0.9.6 起，默认允许名单 `extensions.zotero-claude-bridge.extensions` 里有本插件 ID。改过这项设置的电脑要手动加上。
2. bridge 的文件邮箱（默认关闭）会把所有工具原样转发，包括这两个写工具。建议 bridge 在邮箱入口挡掉它们。
3. 已连接的 MCP 客户端要重连才看得到新工具（bridge 声明了 `listChanged:false`）。

## 5a. 适配 Windows 和 macOS
做法参考了 Claude Bridge for Zotero（同为 MIT）。
- **沿用的部分**：仓库结构（`manifest.json`、`bootstrap.js`、`prefs.js`、`build.sh` 打包 xpi 并生成 `updates.json`、`scripts/install_via_run_javascript.js`）；`pathKit()`（0.9.5 为 Windows 修过的路径规范化：小写盘符、正斜杠、Windows 上比较时忽略大小写）；`io()` / `pu()`（IOUtils、PathUtils 不是全局时从主窗口取）；`setTimeoutCompat`、`waitAtMost`（给文件操作加时间上限）；`homeDir()`。
- **传输文件夹不假设在主目录里**：Windows 上常是 `G:\My Drive\...`，macOS 上是 `~/Library/CloudStorage/GoogleDrive-…/My Drive/...`。唯一允许的根就是用户登记的那个文件夹；“是否在文件夹内”的判断走 `pathKit`。
- **文件名**：批次里一律 `<附件Key>.pdf`，避开 Windows 的非法字符、大小写和 260 字符路径上限；清单里的原文件名只用于核对，落盘的路径和文件名以本机附件记录为准。清单不含任何本机路径，统一用 `\n` 换行，读取时也接受 `\r\n`。
- **时间精度**：两个系统和网盘客户端的 mtime 精度不同。“是不是同一个文件”只看 SHA-256；mtime 只用于“导出过没有”的快速判断和撤回核对，比较时留 2 秒容差。
- **不覆盖的改名**按系统分三条路（3.5 第 5 步），Windows 上路径转成 UTF-16 并加 `\\?\` 前缀以支持长路径。
- **网盘占位符和慢读**：两个系统上 Google Drive 都可能是流式的；macOS 的 CloudStorage 目录可能很慢或被系统权限拦住。所有对传输文件夹的读写都带时间上限，超时或被拒报“等待传输/无法访问”，不算损坏。
- **测试**：真 Zotero 的测试只在 macOS 上跑过。Windows 的路径逻辑用纯函数加 Windows 风格路径在 Node 里测；Windows 的改名调用没有自动测试。

## 6. 测试
- 纯函数（清单读写、判定、路径和文件名检查）：Node。
- 真 Zotero：内存盘上两个独立 profile + 两个空数据目录（甲、乙），各用一个别的端口，不登录同步；一个本地文件夹当网盘。测试用一个只装在测试 profile 里的小驱动插件来操作 Zotero，不进发行包。
- 场景：两边互相缺文件；同 Key 不同内容；附件文件夹里已有全文缓存；附件文件夹不存在；文件夹里有别的文件；占位符/读取超时（缺文件、COMPLETE 先到）；复制中断后重跑；重复挂回同一计划；预览后目标文件出现；**检查之后、提交之前塞进一个不同内容的文件**（验证原子不覆盖）；带批注的附件挂回后批注仍在；`no-agent`、`agent:wrong-file` 被排除；没有用户编号时被拒；撤回及其各项拒绝条件；经 bridge 的 MCP 调用、bridge 只读模式；源码里没有删除调用。
- 测不了：真实 Google Drive 的流式占位符；Windows 实机上的自动测试；之后 WebDAV 上传时会不会冲突；各种 AI 客户端怎么给这些工具分级。

## 7. 顺序
骨架、菜单、文件夹登记、身份和排除 → 盘点和导出 → 清单校验和挂回预览 → 日志、不覆盖提交 → 挂回执行和缓存刷新 → 撤回 → 接 bridge 扩展口 → README。
