/* global window, document, ChromeUtils, Services */
// The window. Everything that touches files is in src/transfer.js; this only shows and asks.
const Zotero = window.arguments[0].Zotero, L = Zotero.FileTransfer, A = Zotero.FileTransferAgent;
const $ = (id) => document.getElementById(id);
const MB = (n) => (n >= 1e9 ? (n / 1e9).toFixed(2) + " GB" : (n / 1e6).toFixed(n >= 1e7 ? 0 : 1) + " MB");
const say = (id, text, cls = "") => { const e = $(id); e.textContent = text; e.className = cls; };
const STATE = { ready: "可以挂回", same: "本机已有同一个文件", different: "本机已有另一个版本，不动", no_record: "本机没有这条附件记录（先同步 Zotero 数据）",
  waiting: "网盘还没把文件传到这台电脑（稍后再试）", excluded: "被排除（no-agent / agent:wrong-file / 名单）", skipped: "跳过" };
const REASON = { other_library: "来自另一个账户", batches_disagree: "不同批次里的文件不一样", not_a_stored_pdf: "不是存储型 PDF", in_trash: "在回收站", parent_differs: "父条目不同",
  filename_differs: "文件名不同", sync_state_to_upload: "本机标记为待上传", sync_state_force_upload: "本机标记为待上传", sync_state_in_conflict: "同步冲突",
  sync_state_force_download: "Zotero 标记为必须重新下载", server_expects_another_file: "Zotero 服务器记录的是另一个文件", synced_hash_differs: "与 Zotero 记录的同步摘要不同",
  folder_has_other_files: "附件文件夹里有别的文件", target_appeared: "目标位置刚刚出现了文件", sync_running: "Zotero 正在同步", source_timeout: "读取网盘超时",
  source_missing: "网盘里还没有这个文件", source_incomplete: "网盘里的文件还不完整", checksum_differs: "校验不符", not_a_pdf: "不是 PDF", cancelled: "已停止",
  not_verified_in_journal: "日志里没有确认", attachment_gone: "附件记录不在了", attachment_in_trash: "附件在回收站", path_changed: "路径变了", file_gone: "文件不在了",
  size_changed: "大小变了", mtime_changed: "修改时间变了", content_changed: "内容变了", zotero_synced_it_since: "Zotero 之后同步过它，说不清是不是当初放的那份", withdrawn_copy_exists: "撤回文件夹里已有同名文件", selftest_failed: "不覆盖自检没有通过", journal_failed: "写不了日志", rename_unsupported: "系统不支持不覆盖改名" };
const reasons = (o) => Object.entries(o || {}).map(([k, n]) => `${REASON[k] || k} ${n}`).join("；");
let plan = null, asked = null;

async function act(msg, work) {
  say(msg, "");
  try { await work(); } catch (e) { say(msg, e.message || String(e), "err"); Zotero.logError(e); }
  refresh();
}
async function refresh() {
  $("folder").textContent = L.folder() || "（还没有选择）";
  say("who", `本机编号 ${L.device()}；${L.identityOrNull() ? "同步账户已确认" : "还没有登录同步账户，不能导出或挂回"}`, L.identityOrNull() ? "sub" : "sub err");
  const b = L.bridge();
  say("ai", b.connected ? "已接通：AI 可以通过 Claude Bridge 调用盘点、导出、挂回预览和挂回。" : !b.installed ? "未接通：这台电脑的 Zotero 没有装 Claude Bridge 插件。手动使用不受影响。"
    : "未接通：Claude Bridge 的允许名单里还没有本插件（extensions.zotero-claude-bridge.extensions）。手动使用不受影响。", "sub");
  $("auto").checked = A.auto(); $("watch").checked = L.autoEnabled();
  const ai = await L.autoInfo();
  say("watchLast", ai.stopped_because ? `自动挂回已暂停（${REASON[ai.stopped_because] || ai.stopped_because}），重启 Zotero 或重新打勾后再试。` : ai.last ? `上次自动挂回：${ai.last.time.replace("T", " ").slice(0, 16)} UTC，放进去 ${ai.last.placed} 个` + (ai.last.still_open ? `，还有 ${ai.last.still_open} 个在等网盘或数据同步。` : "。") : "", ai.stopped_because ? "sub err" : "sub");
  try {
    const s = await L.status();
    const n = s.local;
    say("local", `存储型 PDF 附件 ${n.stored_pdf} 个：有文件 ${n.with_file}（${MB(n.with_file_bytes)}），没有文件 ${n.without_file}，其中等 Zotero 上传的 ${n.waiting_for_upload}（${MB(n.waiting_for_upload_bytes)}）。`);
    const w = [];
    if (s.folder.registered && !s.folder.reachable) w.push("现在打不开传输文件夹。");
    if (s.folder.reachable) w.push(`传输文件夹里有 ${s.batches.filter((x) => x.state === "complete").length} 个完整批次` + (s.batches.some((x) => x.state !== "complete") ? `，${s.batches.filter((x) => x.state !== "complete").length} 个还没写完或还没传到` : "") + "。");
    if (s.interrupted.length) w.push(`上次有 ${s.interrupted.reduce((a, x) => a + x.files.length, 0)} 个文件的操作中途停了，状态无法自动确认（日志在 Zotero 数据目录的 file-transfer/journal）。`);
    if (s.staging_leftovers) w.push(`暂存区留有 ${s.staging_leftovers} 个没用上的文件（Zotero 数据目录的 file-transfer/staging，可以自己清理）。`);
    say("warn", w.join(" "), "sub");
  } catch (e) { say("local", e.message || String(e), "err"); }
  const last = await L.lastWithdrawable();
  say("last", last ? `最近一次挂回（${last.time.replace("T", " ").slice(0, 16)} UTC）放进去 ${last.files} 个文件。撤回会把它们移到 Zotero 数据目录的 file-transfer/withdrawn 里永久保留；已被 Zotero 传到远端的撤不回。` : "没有可以撤回的挂回。", "sub");
  $("withdraw").disabled = !last; $("withdraw").dataset.plan = last ? last.plan : "";
}
const scopeArgs = () => {
  const scope = document.querySelector("input[name=scope]:checked").value;
  return scope === "ids" ? { scope, ids: Zotero.getActiveZoteroPane().getSelectedItems().map((i) => i.id) } : { scope };
};
const skippedText = (s) => { const t = Object.entries(s || {}).map(([k, n]) => ({ in_trash: "在回收站", no_local_file: "本机没有文件", already_exported: "以前导出过且没变", cancelled: "没来得及" }[k] || k.replace("excluded_", "被排除 ")) + " " + n).join("；"); return t ? "（跳过：" + t + "）" : ""; };

$("pick").addEventListener("click", () => act("planMsg", async () => {
  const { FilePicker } = ChromeUtils.importESModule("chrome://zotero/content/modules/filePicker.mjs");
  const fp = new FilePicker(); fp.init(window, "选择传输文件夹", fp.modeGetFolder);
  if ((await fp.show()) === fp.returnOK) { await L.setFolderFromPicker(fp.file); plan = null; $("apply").disabled = true; $("planList").textContent = ""; }
}));
$("count").addEventListener("click", () => act("exportMsg", async () => { const r = await L.exportFiles({ ...scopeArgs(), dry_run: true }); say("exportMsg", `会导出 ${r.would_export} 个文件，${MB(r.bytes)}。${skippedText(r.skipped)}`); }));
$("export").addEventListener("click", () => act("exportMsg", async () => {
  const r = await L.exportFiles(scopeArgs());
  say("exportMsg", r.exported ? `已导出 ${r.exported} 个文件（${MB(r.bytes)}）到批次 ${r.batch}。${r.failed_count ? `失败 ${r.failed_count} 个。` : ""}${skippedText(r.skipped)} 等网盘传完，再到另一台电脑上挂回。` : `没有需要导出的文件。${skippedText(r.skipped)}`, r.failed_count ? "err" : "ok");
}));
function showPlan(v) {
  const box = $("planList"); box.textContent = "";
  for (const [k, n] of Object.entries(v.counts)) { const d = document.createElement("div"), b = document.createElement("b"), s = document.createElement("span"); b.textContent = n; s.textContent = STATE[k] || k; d.append(b, s); box.append(d); }
  const ready = v.counts.ready || 0;
  $("apply").disabled = !ready; $("apply").textContent = ready ? `挂回 ${ready} 个文件` : "挂回";
  say("planMsg", `读了 ${v.batches_read ?? "…"} 个批次。` + (ready ? `可以挂回 ${ready} 个（${MB(v.ready_bytes)}）。` : "没有可以挂回的文件。") + (Object.keys(v.reasons).length ? " 跳过的原因：" + reasons(v.reasons) : ""));
}
$("plan").addEventListener("click", () => act("planMsg", async () => { plan = await L.plan({}); showPlan(plan); }));
$("apply").addEventListener("click", () => act("planMsg", async () => {
  if (!plan) return; $("apply").disabled = true;
  const r = await L.apply(plan.plan_id); plan = null;
  say("planMsg", `放进去 ${r.placed}/${r.of} 个。` + (reasons(r.reasons) ? " 其余：" + reasons(r.reasons) + "。" : "") + (r.stopped_because ? ` 中途停止（${REASON[r.stopped_because] || r.stopped_because}）。` : ""), r.placed === r.of ? "ok" : "");
}));
$("withdraw").addEventListener("click", () => act("withdrawMsg", async () => {
  const id = $("withdraw").dataset.plan; if (!id) return;
  if (!Services.prompt.confirm(window, "撤回上次挂回", "把上次挂回放进去的文件从附件文件夹移到 file-transfer/withdrawn（永久保留，不删除）。\n这些附件在 Zotero 里会重新变成“没有文件”。继续吗？")) return;
  const r = await L.withdraw(id);
  say("withdrawMsg", `已撤回 ${r.withdrawn}/${r.of} 个。` + (reasons(r.reasons) ? " 没动的：" + reasons(r.reasons) + "。" : ""));
}));
$("auto").addEventListener("change", () => A.setAuto($("auto").checked));
$("watch").addEventListener("change", () => L.setAutoWatch($("watch").checked));
$("stop").addEventListener("click", () => L.cancel());
$("askYes").addEventListener("click", () => { if (asked) { A.allow(asked.plan); $("ask").hidden = true; asked = null; } });
$("askNo").addEventListener("click", () => { if (asked) { A.deny(asked.plan); $("ask").hidden = true; asked = null; } });

window.FileTransferUI = {
  job(a) { // an agent asks to apply a plan
    if (!a || a.state !== "waiting_for_user") return;
    asked = a; const v = a.view;
    $("askText").textContent = `把 ${v.counts.ready || 0} 个文件（${MB(v.ready_bytes)}）放回各自的附件。只放到没有文件的位置，不覆盖。`; $("ask").hidden = false;
  },
  progress(text) { $("bar").hidden = false; $("stop").hidden = false; $("progress").textContent = text; },
  idle() { $("bar").hidden = true; $("stop").hidden = true; $("progress").textContent = ""; refresh(); },
};
window.FileTransferUI.job(window.arguments[0].job || A.waiting());
refresh();
