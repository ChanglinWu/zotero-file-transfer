/* global Zotero, Services, Components, ChromeUtils */
/*
 * File Transfer: carry the original attachment files between two computers through a folder on a
 * cloud drive, and put each back into the attachment with the same key.
 *
 * Rules this file keeps:
 *  - No call that deletes a file, a folder or an item. Leftovers stay where they are.
 *  - A file is only ever put where no file is. The last step is a rename that the operating
 *    system itself refuses when the target exists.
 *  - syncState, storageHash and storageModTime are read, never written.
 *  - The transfer folder is set by the user in the window. Nothing else here changes it.
 */
Zotero.FileTransfer = new function () {
  const C = Zotero.FileTransferCore, L = this;
  const ID = "file-transfer@changlinwu.zotero";
  const PREF = "extensions.file-transfer.";
  const PLAN_MS = 60 * 60 * 1000;
  const CHUNK = 4 * 1024 * 1024;
  const SHORT_WAIT = 20 * 1000;         // one stat, listing or small read in the transfer folder
  const TIMED_OUT = Symbol("timed out");
  const Ci = Components.interfaces, Cc = Components.classes;
  const plans = new Map();
  let version = "", win = null, busy = null, libs = null;
  this.ID = ID;
  this._test = null; // set only by the test driver, which runs inside a test Zotero

  // IOUtils and PathUtils are not globals in every scope a plugin script runs in
  const io = () => (typeof IOUtils !== "undefined" ? IOUtils : Zotero.getMainWindow().IOUtils);
  const pu = () => (typeof PathUtils !== "undefined" ? PathUtils : Zotero.getMainWindow().PathUtils);
  const getPref = (k) => Zotero.Prefs.get(PREF + k, true);
  const setPref = (k, v) => Zotero.Prefs.set(PREF + k, v, true);
  const fail = (m, code) => { const e = new Error(m); if (code) e.code = code; throw e; };
  const nowISO = () => new Date().toISOString();
  function randomHex(bytes) {
    const g = Cc["@mozilla.org/security/random-generator;1"].getService(Ci.nsIRandomGenerator);
    return Array.from(g.generateRandomBytes(bytes), (b) => b.toString(16).padStart(2, "0")).join("");
  }
  function setTimeoutCompat(fn, ms) {
    const t = Cc["@mozilla.org/timer;1"].createInstance(Ci.nsITimer);
    t.initWithCallback({ notify: fn }, ms, Ci.nsITimer.TYPE_ONE_SHOT);
    return t;
  }
  // A cloud-drive folder can hang on a file that is not on this computer yet: every call into it gets a limit.
  async function waitAtMost(promise, ms) {
    let timer;
    const late = new Promise((resolve) => { timer = setTimeoutCompat(() => resolve(TIMED_OUT), ms); });
    promise.catch(() => {}); // a late failure must not become an unhandled rejection
    try { return await Promise.race([promise, late]); } finally { timer.cancel(); }
  }
  const copyWait = (size) => 60 * 1000 + Math.ceil(size / (1024 * 1024)) * 1000;
  const notFound = (e) => e && (e.name === "NotFoundError" || /NotFound|NS_ERROR_FILE_NOT_FOUND/.test(String(e.name) + String(e.message)));

  this.init = function (o) {
    version = o.version;
    if (!C.isDevice(getPref("device") || "")) setPref("device", randomHex(4));
    if (L.autoEnabled()) startAuto();
  };
  this.shutdown = function () {
    stopAuto();
    if (win && !win.closed) win.close();
    if (libs) { for (const l of Object.values(libs)) try { l.close(); } catch (e) {} libs = null; }
  };
  this.version = () => version;

  // ---- menu and window -----------------------------------------------------
  const MENU = "file-transfer-menu";
  this.addMenu = function (w) {
    const d = w.document, pop = d.getElementById("menu_ToolsPopup");
    if (!pop || d.getElementById(MENU)) return;
    const mi = d.createXULElement("menuitem");
    mi.id = MENU; mi.setAttribute("label", "文件搬运…");
    mi.addEventListener("command", () => L.openWindow());
    pop.append(mi);
  };
  this.removeMenu = (w) => w.document.getElementById(MENU)?.remove();
  this.window = () => (win && !win.closed ? win : null);
  this.openWindow = function (job) {
    if (win && !win.closed) { win.focus(); if (job) win.FileTransferUI?.job(job); return; }
    const main = Zotero.getMainWindow() || fail("请先打开 Zotero 主窗口");
    win = main.openDialog("chrome://file-transfer/content/transfer.xhtml", "file-transfer", "chrome,centerscreen,resizable,width=720,height=760,dialog=no", { Zotero, job });
  };

  // ---- places ---------------------------------------------------------------
  const dataRoot = (...rest) => pu().join(Zotero.DataDirectory.dir, "file-transfer", ...rest);
  const storageRoot = () => pu().join(Zotero.DataDirectory.dir, "storage");
  this.device = () => getPref("device");
  this.folder = () => String(getPref("folder") || "");
  function kit() {
    const f = L.folder();
    if (!f) fail("还没有登记传输文件夹。请在 Zotero 的“工具 → 文件搬运…”里选择。", "no_folder");
    return C.pathKit(f);
  }
  // Called by the window after the user picked a folder. No tool for agents calls this.
  this.setFolderFromPicker = async function (path) {
    const k = C.pathKit(path), p = k.root;
    if (!k.abs(p)) fail("请选择一个文件夹");
    let st; try { st = await waitAtMost(io().stat(p), SHORT_WAIT); } catch (e) { fail("打不开这个文件夹：" + p); }
    if (st === TIMED_OUT || st.type !== "directory") fail("打不开这个文件夹：" + p);
    const data = C.pathKit(Zotero.DataDirectory.dir);
    if (k.same(p, data.root) || data.inside(p) || k.inside(data.root)) fail("传输文件夹不能是 Zotero 的数据目录，也不能互相包含。请在网盘里另建一个专用文件夹。");
    setPref("folder", p);
    return p;
  };
  function identity() {
    const lib = C.libraryOf(Zotero.Users.getCurrentUserID());
    if (!lib) fail("这个 Zotero 还没有登录过同步账户，无法确认两台电脑上是同一个文库。请先在 Zotero 的“设置 → 同步”里登录并同步一次。", "no_identity");
    return lib;
  }
  this.identityOrNull = () => C.libraryOf(Zotero.Users.getCurrentUserID());
  const isLink = (path) => { try { return Zotero.File.pathToFile(path).isSymlink(); } catch (e) { return false; } };
  async function statOrNull(path, ms) {
    let st;
    try { st = ms ? await waitAtMost(io().stat(path), ms) : await io().stat(path); } catch (e) { if (notFound(e)) return null; throw e; }
    return st;
  }

  // ---- one job at a time -----------------------------------------------------
  this.busy = () => (busy ? { kind: busy.kind, progress: busy.progress, started: busy.started } : null);
  this.cancel = () => { if (busy) busy.cancel = true; };
  async function locked(kind, work) {
    if (busy) fail(`另一个任务还在进行：${busy.kind}（${busy.progress || "开始"}）`, "busy");
    const me = busy = { kind, progress: "", cancel: false, started: nowISO() };
    try { return await work(me); } finally { busy = null; ui("idle"); }
  }
  const ui = (what, data) => { try { L.window()?.FileTransferUI?.[what]?.(data); } catch (e) { Zotero.logError(e); } };
  const step = (me, text, onProgress) => { me.progress = text; try { onProgress?.(text); } catch (e) {} ui("progress", text); };

  // ---- hashes ----------------------------------------------------------------
  const hasher = (alg) => { const h = Cc["@mozilla.org/security/hash;1"].createInstance(Ci.nsICryptoHash); h.init(h[alg]); return h; };
  const hex = (bin) => Array.from(bin, (ch) => ch.charCodeAt(0).toString(16).padStart(2, "0")).join("");
  // SHA-256 and MD5 in one pass, a chunk at a time. chunkWait: limit per read, for files in the transfer folder.
  async function hashFile(path, chunkWait) {
    const s = hasher("SHA256"), m = hasher("MD5");
    let offset = 0, head = null;
    for (;;) {
      const read = io().read(path, { offset, maxBytes: CHUNK });
      const buf = chunkWait ? await waitAtMost(read, chunkWait) : await read;
      if (buf === TIMED_OUT) fail("读取超时", "timeout");
      if (!buf.length) break;
      if (!head) head = buf.slice(0, 5);
      s.update(buf, buf.length); m.update(buf, buf.length);
      offset += buf.length;
      if (buf.length < CHUNK) break;
    }
    return { size: offset, sha256: hex(s.finish(false)), md5: hex(m.finish(false)), isPDF: !!head && String.fromCharCode(...head) === "%PDF-" };
  }
  const sha256Of = (bytes) => { const s = hasher("SHA256"); s.update(bytes, bytes.length); return hex(s.finish(false)); };

  // ---- a rename the operating system refuses when the target exists -------------
  // Returns "ok" or "exists"; throws on anything else. There is no fallback to an ordinary move.
  function renameExcl(from, to) {
    const { ctypes } = ChromeUtils.importESModule("resource://gre/modules/ctypes.sys.mjs");
    libs ||= {};
    if (Zotero.isMac) {
      const lib = libs.c ||= ctypes.open("libSystem.B.dylib");
      const f = libs.f ||= lib.declare("renamex_np", ctypes.default_abi, ctypes.int, ctypes.char.ptr, ctypes.char.ptr, ctypes.unsigned_int);
      if (f(from, to, 0x4 /* RENAME_EXCL */) === 0) return "ok";
      const err = ctypes.errno;
      if (err === 17 /* EEXIST */) return "exists";
      fail("系统拒绝了改名（errno " + err + "）", "rename_failed");
    }
    if (Zotero.isWin) {
      const lib = libs.c ||= ctypes.open("kernel32.dll");
      const f = libs.f ||= lib.declare("MoveFileExW", ctypes.winapi_abi, ctypes.int, ctypes.char16_t.ptr, ctypes.char16_t.ptr, ctypes.uint32_t);
      if (f(C.winLongPath(from), C.winLongPath(to), 0 /* no MOVEFILE_REPLACE_EXISTING, no MOVEFILE_COPY_ALLOWED */)) return "ok";
      const err = ctypes.winLastError;
      if (err === 183 /* ERROR_ALREADY_EXISTS */ || err === 80 /* ERROR_FILE_EXISTS */) return "exists";
      fail("系统拒绝了改名（Windows 错误 " + err + "）", "rename_failed");
    }
    if (Zotero.isLinux) {
      const lib = libs.c ||= ctypes.open("libc.so.6");
      const f = libs.f ||= lib.declare("renameat2", ctypes.default_abi, ctypes.int, ctypes.int, ctypes.char.ptr, ctypes.int, ctypes.char.ptr, ctypes.unsigned_int);
      if (f(-100 /* AT_FDCWD */, from, -100, to, 1 /* RENAME_NOREPLACE */) === 0) return "ok";
      const err = ctypes.errno;
      if (err === 17) return "exists";
      fail("系统拒绝了改名（errno " + err + "）", "rename_failed");
    }
    fail("这个系统上没有可靠的“不覆盖改名”，不执行", "rename_unsupported");
  }
  this._renameExcl = renameExcl; // for the tests

  // Before the first import of a Zotero session, try that rename on two small files of our own:
  // onto an existing file it must be refused and leave both untouched; onto a free name it must work.
  // If this computer's system does not behave so, no import runs. The files stay in file-transfer/selftest/.
  let selfTested = null;
  async function selfTest() {
    if (selfTested) return selfTested;
    try {
      const dir = dataRoot("selftest", C.batchName(new Date(), randomHex(2)));
      await io().makeDirectory(dir, { createAncestors: true, ignoreExisting: false });
      const a = pu().join(dir, "a 文件.pdf"), b = pu().join(dir, "b.pdf"), c = pu().join(dir, "c.pdf");
      await io().writeUTF8(a, "AAA", { mode: "create" }); await io().writeUTF8(b, "BBB", { mode: "create" });
      const onto = renameExcl(a, b);
      if (onto !== "exists" || (await io().readUTF8(a)) !== "AAA" || (await io().readUTF8(b)) !== "BBB") fail("改名到已有文件上没有被系统拒绝");
      const free = renameExcl(a, c);
      if (free !== "ok" || (await io().readUTF8(c)) !== "AAA" || (await io().exists(a)) || (await io().readUTF8(b)) !== "BBB") fail("改名到空位置没有成功");
      selfTested = { ok: true };
    } catch (e) { return { ok: false, error: String(e.message || e) }; } // not remembered: it is tried again next time
    return selfTested;
  }
  this.selfTest = selfTest;

  // ---- the local library (read only) -----------------------------------------
  const libraryID = () => Zotero.Libraries.userLibraryID;
  async function taggedIDs(tag) {
    return new Set(await Zotero.DB.columnQueryAsync("SELECT itemID FROM itemTags JOIN tags USING (tagID) WHERE name=? COLLATE NOCASE", [tag]));
  }
  // Stored PDF attachments of My Library. agent: also leave out what the user keeps from agents.
  async function localAttachments({ agent = false, excludeKeys = [], onlyKeys = null } = {}) {
    const stored = [Zotero.Attachments.LINK_MODE_IMPORTED_FILE, Zotero.Attachments.LINK_MODE_IMPORTED_URL];
    const rows = await Zotero.DB.queryAsync(
      "SELECT IA.itemID AS id, I.key AS akey, IA.parentItemID AS parentID, P.key AS parentKey, IA.path AS path, IA.syncState AS syncState, " +
      "IA.storageHash AS syncedHash, IA.storageModTime AS syncedMtime, " +
      "(SELECT COUNT(*) FROM deletedItems D WHERE D.itemID=IA.itemID OR D.itemID=IA.parentItemID) AS trashed " +
      "FROM itemAttachments IA JOIN items I ON I.itemID=IA.itemID LEFT JOIN items P ON P.itemID=IA.parentItemID " +
      `WHERE I.libraryID=? AND IA.linkMode IN (${stored.join(",")}) AND IA.contentType=?`, [libraryID(), C.PDF]);
    const wrong = await taggedIDs("agent:wrong-file"), hidden = agent ? await taggedIDs("no-agent") : new Set(), listed = new Set(excludeKeys);
    const out = [];
    for (const r of rows) {
      if (onlyKeys && !onlyKeys.has(r.akey)) continue;
      const path = String(r.path || ""), filename = path.startsWith("storage:") ? path.slice(8) : "";
      out.push({ id: r.id, akey: r.akey, parentID: r.parentID || null, parentKey: r.parentKey || null, filename, syncState: r.syncState, syncedHash: r.syncedHash || null,
        syncedMtime: r.syncedMtime || null, trashed: !!r.trashed, storedPDF: true,
        excluded: wrong.has(r.id) ? "agent:wrong-file" : hidden.has(r.id) || hidden.has(r.parentID) ? "no-agent" : listed.has(r.akey) ? "listed" : null });
    }
    return out;
  }
  const folderOf = (akey) => pu().join(storageRoot(), akey);
  const targetOf = (rec) => pu().join(storageRoot(), rec.akey, rec.filename);
  // What else is in the attachment's folder. Zotero's own cache files are fine; anything else stops an import.
  async function inspectFolder(akey, filename) {
    const dir = folderOf(akey), st = await statOrNull(dir);
    if (!st) return { exists: false, strangers: [] };
    if (st.type !== "directory" || isLink(dir)) return { exists: true, strangers: ["(不是普通文件夹)"] };
    const strangers = [];
    for (const child of await io().getChildren(dir)) {
      const name = pu().filename(child);
      if (name === filename) continue;
      const cs = await statOrNull(child);
      if (!(C.SIDE_FILES.has(name) && cs && cs.type === "regular" && !isLink(child))) strangers.push(name);
    }
    return { exists: true, strangers };
  }
  // The MD5 of this attachment's file as Zotero's server last described it (from Zotero's own cache of synced item data), or null
  async function serverHash(akey) {
    try {
      const data = await Zotero.DB.valueQueryAsync("SELECT data FROM syncCache WHERE libraryID=? AND key=? AND syncObjectTypeID=(SELECT syncObjectTypeID FROM syncObjectTypes WHERE name='item') " +
        "ORDER BY version DESC LIMIT 1", [libraryID(), akey]);
      if (!data) return null;
      const o = JSON.parse(data), md5 = (o.data || o).md5;
      return typeof md5 === "string" && /^[0-9a-f]{32}$/.test(md5) ? md5 : null;
    } catch (e) { Zotero.logError(e); return null; }
  }
  // The local side of the import decision for one attachment
  async function localState(rec, entry) {
    if (!rec) return null;
    if (!rec.filename) return { ...rec, storedPDF: false };
    const target = targetOf(rec), st = await statOrNull(target);
    let file = null;
    if (st) file = st.type === "regular" && st.size === entry.size ? { size: st.size, sha256: (await hashFile(target)).sha256 } : { size: st.size, sha256: "" };
    return { ...rec, file, serverHash: file ? null : await serverHash(rec.akey), folder: await inspectFolder(rec.akey, rec.filename) };
  }

  this.inventory = async function ({ agent = false } = {}) {
    const rows = await localAttachments({ agent });
    const n = { stored_pdf: 0, with_file: 0, with_file_bytes: 0, without_file: 0, waiting_for_upload: 0, waiting_for_upload_bytes: 0, in_trash: 0, excluded: {} };
    for (const r of rows) {
      if (r.trashed) { n.in_trash++; continue; }
      if (r.excluded) { n.excluded[r.excluded] = (n.excluded[r.excluded] || 0) + 1; continue; }
      n.stored_pdf++;
      const st = r.filename ? await statOrNull(targetOf(r)) : null;
      if (!st) { n.without_file++; continue; }
      n.with_file++; n.with_file_bytes += st.size;
      if (r.syncState === C.SYNC.TO_UPLOAD || r.syncState === C.SYNC.FORCE_UPLOAD) { n.waiting_for_upload++; n.waiting_for_upload_bytes += st.size; }
    }
    return n;
  };

  // ---- the transfer folder ---------------------------------------------------
  async function children(dir) {
    const r = await waitAtMost(io().getChildren(dir), SHORT_WAIT);
    if (r === TIMED_OUT) fail("读取传输文件夹超时：" + dir, "timeout");
    return r;
  }
  async function readBytes(path) {
    const r = await waitAtMost(io().read(path), SHORT_WAIT);
    if (r === TIMED_OUT) fail("读取超时", "timeout");
    return r;
  }
  // Every batch in the folder. Only names of the expected shape are looked at; nothing is hashed except the manifest.
  async function scan({ onlyDevice = null, withEntries = true, light = false } = {}) {
    const k = kit(), out = [];
    const root = await statOrNull(k.root, SHORT_WAIT);
    if (!root || root === TIMED_OUT || root.type !== "directory") fail("现在打不开传输文件夹：" + k.root + "（网盘没有挂上？）", "folder_unreachable");
    for (const devDir of await children(k.root)) {
      const device = pu().filename(devDir);
      if (!C.isDevice(device) || (onlyDevice && device !== onlyDevice) || isLink(devDir)) continue;
      const ds = await statOrNull(devDir, SHORT_WAIT); if (!ds || ds === TIMED_OUT || ds.type !== "directory") continue;
      for (const dir of await children(devDir)) {
        const batch = pu().filename(dir);
        if (!C.isBatch(batch) || isLink(dir)) continue;
        const b = { device, batch, mine: device === L.device(), state: "incomplete", files: 0, bytes: 0, entries: [], errors: [] };
        out.push(b);
        try {
          const done = await statOrNull(pu().join(dir, "COMPLETE"), SHORT_WAIT);
          if (done === TIMED_OUT) { b.state = "waiting"; continue; }
          if (!done) continue;
          const head = C.parseComplete(new TextDecoder().decode(await readBytes(pu().join(dir, "COMPLETE"))));
          if (!head) { b.state = "bad"; b.errors.push("COMPLETE 读不懂"); continue; }
          b.files = head.files; b.bytes = head.bytes; b.created = head.created;
          if (light) { b.state = "marked"; b.manifestSha256 = head.manifestSha256; continue; } // only the small marker file is read
          const ms = await statOrNull(pu().join(dir, "manifest.jsonl"), SHORT_WAIT);
          if (!ms || ms === TIMED_OUT) { b.state = "waiting"; continue; } // the marker can arrive before the rest
          const bytes = await readBytes(pu().join(dir, "manifest.jsonl"));
          b.manifestSha256 = sha256Of(bytes);
          if (b.manifestSha256 !== head.manifestSha256) { b.state = bytes.length ? "bad" : "waiting"; b.errors.push("清单与 COMPLETE 里的摘要不符"); continue; }
          const p = C.parseManifest(new TextDecoder().decode(bytes));
          b.errors.push(...p.errors.slice(0, 20));
          if (withEntries) b.entries = p.entries;
          b.state = "complete";
        } catch (e) { b.state = e.code === "timeout" ? "waiting" : "bad"; b.errors.push(String(e.message || e)); }
      }
    }
    out.sort((a, b) => (a.batch < b.batch ? -1 : a.batch > b.batch ? 1 : 0));
    return out;
  }
  const sourceOf = (k, c) => k.join(c.device, c.batch, "files", C.fileNameFor(c.entry.akey));

  // ---- export ----------------------------------------------------------------
  // scope: "pending_upload" | "all" | "keys" (attachment or parent keys) | "ids" (item ids, from the window's selection)
  this.exportFiles = (a = {}, onProgress) => locked("导出", async (me) => {
    const library = identity(), k = kit(), device = L.device();
    const root = await statOrNull(k.root, SHORT_WAIT);
    if (!root || root === TIMED_OUT || root.type !== "directory") fail("现在打不开传输文件夹：" + k.root, "folder_unreachable");
    let rows = await localAttachments({ agent: !!a.agent, excludeKeys: a.exclude_keys || [] });
    const scope = a.scope || "pending_upload";
    if (scope === "pending_upload") rows = rows.filter((r) => r.syncState === C.SYNC.TO_UPLOAD || r.syncState === C.SYNC.FORCE_UPLOAD);
    else if (scope === "keys") { const want = new Set(a.keys || []); if (!want.size) fail("请给出 keys"); rows = rows.filter((r) => want.has(r.akey) || want.has(r.parentKey)); }
    else if (scope === "ids") { const want = new Set(a.ids || []); rows = rows.filter((r) => want.has(r.id) || want.has(r.parentID)); }
    else if (scope !== "all") fail("scope 只能是 pending_upload、all 或 keys");

    // what this computer exported before and has not changed since
    const before = new Map();
    if (!a.again) for (const b of await scan({ onlyDevice: device })) if (b.state === "complete") for (const e of b.entries) before.set(e.akey, e);

    const skipped = {}, todo = [], skip = (why) => { skipped[why] = (skipped[why] || 0) + 1; };
    let bytes = 0;
    for (const r of rows) {
      if (r.trashed) { skip("in_trash"); continue; }
      if (r.excluded) { skip("excluded_" + r.excluded); continue; }
      const st = r.filename ? await statOrNull(targetOf(r)) : null;
      if (!st || st.type !== "regular" || st.size < 1) { skip("no_local_file"); continue; }
      const old = before.get(r.akey);
      if (old && old.size === st.size && C.mtimeSame(old.mtimeMs, st.lastModified)) { skip("already_exported"); continue; }
      todo.push({ r, size: st.size, mtimeMs: st.lastModified }); bytes += st.size;
    }
    if (a.dry_run) return { dry_run: true, would_export: todo.length, bytes, skipped };
    if (!todo.length) return { exported: 0, bytes: 0, skipped, message: "没有需要导出的文件" };

    const batch = C.batchName(new Date(), randomHex(2)), dir = k.join(device, batch), files = k.join(device, batch, "files");
    await io().makeDirectory(files, { createAncestors: true, ignoreExisting: false });
    const entries = [], failed = [];
    let done = 0, outBytes = 0;
    for (const t of todo) {
      if (me.cancel) { skipped.cancelled = todo.length - done; break; }
      step(me, `正在导出 ${++done}/${todo.length}`, onProgress);
      const src = targetOf(t.r), final = pu().join(files, C.fileNameFor(t.r.akey)), part = final + ".partial";
      try {
        if ((await waitAtMost(io().copy(src, part, { noOverwrite: true }), copyWait(t.size))) === TIMED_OUT) fail("写入传输文件夹超时", "timeout");
        const h = await hashFile(part, copyWait(CHUNK));
        const again = await statOrNull(src);
        if (!again || again.size !== t.size || again.lastModified !== t.mtimeMs || h.size !== t.size) fail("复制过程中原文件变了，这次不导出它");
        if (!h.isPDF) fail("不是 PDF 文件");
        const entry = { akey: t.r.akey, parentKey: t.r.parentKey, library, filename: t.r.filename, size: h.size, sha256: h.sha256, md5: h.md5, mtimeMs: Math.max(1, Math.round(t.mtimeMs)), contentType: C.PDF };
        C.manifestLine(entry); // throws if anything is off, before the file gets its final name
        await io().move(part, final, { noOverwrite: true }); // a fresh folder with a random name, made by this run
        entries.push(entry); outBytes += h.size;
      } catch (e) { failed.push({ akey: t.r.akey, error: String(e.message || e) }); }
    }
    if (entries.length) {
      const text = C.manifestText(entries), bytesOut = new TextEncoder().encode(text);
      await io().write(pu().join(dir, "manifest.jsonl"), bytesOut, { mode: "create", flush: true });
      await io().writeUTF8(pu().join(dir, "COMPLETE"), C.completeText({ manifestSha256: sha256Of(bytesOut), files: entries.length, bytes: outBytes, created: nowISO() }), { mode: "create", flush: true });
    }
    return { device, batch: entries.length ? batch : null, exported: entries.length, bytes: outBytes, skipped, failed_count: failed.length, failed: failed.slice(0, 50),
      ...(me.cancel ? { cancelled: true } : {}) };
  });

  // ---- import: the plan --------------------------------------------------------
  // Reads the batches, decides for every attachment key, writes nothing.
  this.plan = (a = {}, onProgress) => locked("挂回预览", async (me) => {
    const library = identity(), k = kit();
    let batches = await scan();
    if (a.batches?.length) { const want = new Set(a.batches); batches = batches.filter((b) => want.has(b.device + "/" + b.batch)); }
    const complete = batches.filter((b) => b.state === "complete");
    const byKey = new Map();
    for (const b of complete) for (const entry of b.entries) (byKey.get(entry.akey) || byKey.set(entry.akey, []).get(entry.akey)).push({ device: b.device, batch: b.batch, entry });
    if (a.only) { const keep = a.only(complete); for (const key of [...byKey.keys()]) if (!keep.has(key)) byKey.delete(key); } // the automatic import looks only at what is new or still open
    const local = new Map((await localAttachments({ agent: !!a.agent, excludeKeys: a.exclude_keys || [] })).map((r) => [r.akey, r]));
    const allKeys = new Set(await Zotero.DB.columnQueryAsync("SELECT key FROM items WHERE libraryID=?", [libraryID()]));
    const rows = [], picks = new Map();
    let i = 0;
    for (const [akey, cands] of byKey) {
      if (me.cancel) fail("已停止");
      if (++i % 25 === 0) step(me, `正在核对 ${i}/${byKey.size}`, onProgress);
      const rec = local.get(akey) || (allKeys.has(akey) ? { storedPDF: false } : null);
      for (const c of cands) {
        const src = sourceOf(k, c);
        let st = null; try { st = k.inside(src) && !isLink(src) ? await statOrNull(src, SHORT_WAIT) : null; } catch (e) {}
        c.source = st && st !== TIMED_OUT && st.type === "regular" && st.size === c.entry.size ? "ok" : "waiting";
      }
      const d = C.decide(cands, rec && rec.storedPDF ? await localState(rec, cands[0].entry) : rec, library);
      const row = { akey, state: d.state, ...(d.reason ? { reason: d.reason } : {}), size: cands[0].entry.size, batches: cands.map((c) => c.device + "/" + c.batch) };
      if (d.state === "ready") { picks.set(akey, d.pick); row.from = d.pick.device + "/" + d.pick.batch; }
      rows.push(row);
    }
    const id = "plan_" + randomHex(5), created = Date.now();
    const plan = { id, created, library, folder: k.root, rows, picks, state: "new", agent: !!a.agent, excludeKeys: a.exclude_keys || [], result: null,
      manifests: complete.map((b) => `${b.device}/${b.batch}:${b.manifestSha256}`) };
    plans.set(id, plan);
    for (const [pid, p] of plans) if (p.state !== "running" && Date.now() - p.created > 6 * PLAN_MS) plans.delete(pid);
    return L.planView(plan, { batches });
  });
  this.planView = function (plan, extra = {}) {
    const ready = plan.rows.filter((r) => r.state === "ready");
    return { plan_id: plan.id, state: plan.state, expires: new Date(plan.created + PLAN_MS).toISOString(), counts: C.tally(plan.rows, (r) => r.state),
      reasons: C.tally(plan.rows.filter((r) => r.reason), (r) => r.reason), ready_bytes: ready.reduce((n, r) => n + r.size, 0),
      ...(extra.batches ? { batches_read: extra.batches.filter((b) => b.state === "complete").length,
        batches_not_ready: extra.batches.filter((b) => b.state !== "complete").map((b) => ({ batch: b.device + "/" + b.batch, state: b.state, errors: b.errors.slice(0, 3) })) } : {}),
      ...(plan.result ? { result: plan.result.summary } : {}) };
  };
  this.getPlan = (id) => plans.get(id) || null;

  // ---- journal -------------------------------------------------------------------
  const journalFile = (planID) => dataRoot("journal", planID + ".jsonl");
  // Appended and flushed before the step it describes. If this fails, the caller must not go on.
  async function journal(planID, line) {
    await io().makeDirectory(dataRoot("journal"), { createAncestors: true, ignoreExisting: true });
    await io().writeUTF8(journalFile(planID), JSON.stringify({ time: nowISO(), ...line }) + "\n", { mode: "appendOrCreate", flush: true });
  }
  this.journals = async function () {
    const dir = dataRoot("journal"), out = [];
    if (!(await statOrNull(dir))) return out;
    for (const f of await io().getChildren(dir)) {
      const m = /^(plan_[0-9a-f]{10})\.jsonl$/.exec(pu().filename(f)); if (!m) continue;
      const j = C.journalState(await io().readUTF8(f)), running = plans.get(m[1])?.state === "running" || busy?.plan === m[1];
      out.push({ plan: m[1], time: j.head?.time || "", counts: C.tally(j.entries, (e) => e.state), unreadable_lines: j.bad, entries: j.entries,
        interrupted: running ? [] : j.entries.filter((e) => C.INTERRUPTED.has(e.state)).map((e) => ({ akey: e.akey, state: e.state })) });
    }
    out.sort((a, b) => (a.time < b.time ? -1 : 1));
    return out;
  };

  // ---- import: apply -------------------------------------------------------------
  async function refresh(rec) {
    try {
      const item = await Zotero.Items.getAsync(rec.id);
      await item.fileExists(); // Zotero's own way to refresh its "file exists" cache and the parent's attachment state
      for (const id of [rec.id, rec.parentID].filter(Boolean)) Zotero.Notifier.trigger("redraw", "item", id, { column: "hasAttachment" });
    } catch (e) { Zotero.logError(e); }
  }
  const syncing = () => !!Zotero.Sync.Runner.syncInProgress;

  this.apply = (planID, onProgress) => {
    const plan = plans.get(planID) || fail("没有这个计划，或 Zotero 重启过。请重新生成挂回预览。", "no_plan");
    if (plan.state === "running") return Promise.resolve({ plan_id: plan.id, state: "running", progress: busy?.progress || "" });
    if (plan.state === "done") return Promise.resolve({ plan_id: plan.id, state: "done", already_done: true, ...plan.result.summary });
    return locked("挂回", async (me) => {
      if (plan.state !== "new") fail("这个计划已经在执行或执行过了");
      if (Date.now() - plan.created > PLAN_MS) fail("这个计划已经过期（超过 60 分钟），请重新生成挂回预览。", "plan_expired");
      const k = kit(), library = identity();
      if (!k.same(k.root, plan.folder) || library !== plan.library) fail("传输文件夹或账户在预览之后变了，请重新生成挂回预览。");
      if (syncing()) fail("Zotero 正在同步，等它结束后再挂回。", "sync_running");
      const st = await selfTest();
      if (!st.ok) fail("这台电脑上“不覆盖改名”的自检没有通过，不执行挂回：" + st.error, "selftest_failed");
      const todo = plan.rows.filter((r) => r.state === "ready");
      plan.state = "running"; me.plan = plan.id;
      const results = [];
      let stop = null;
      try {
        if (todo.length) await journal(plan.id, { plan: plan.id, library, device: L.device(), version, files: todo.length });
        let n = 0;
        for (const row of todo) {
          if (me.cancel) stop = "cancelled";
          if (stop) { results.push({ akey: row.akey, result: "not_done", reason: stop }); continue; }
          step(me, `正在挂回 ${++n}/${todo.length}`, onProgress);
          let r;
          try { r = await placeOne(plan, row, k, library); }
          catch (e) { r = { result: "failed", reason: String(e.message || e) }; if (e.code === "journal_failed" || e.code === "rename_unsupported") stop = e.code; }
          if (r.reason === "sync_running") stop = "sync_running";
          results.push({ akey: row.akey, ...r });
        }
      } finally {
        const summary = { placed: results.filter((r) => r.result === "placed").length, of: todo.length, results: C.tally(results, (r) => r.result),
          reasons: C.tally(results.filter((r) => r.reason), (r) => r.reason), journal: todo.length ? journalFile(plan.id) : null, ...(stop ? { stopped_because: stop } : {}) };
        plan.result = { summary, results }; plan.state = "done";
      }
      return { plan_id: plan.id, state: "done", ...plan.result.summary };
    });
  };

  // One file: staging copy -> verify -> journal -> re-check -> exclusive rename -> verify -> refresh.
  async function placeOne(plan, row, k, library) {
    const pick = plan.picks.get(row.akey), e = pick.entry, src = sourceOf(k, pick);
    if (!k.inside(src) || isLink(src)) return { result: "skipped", reason: "source_path_refused" };
    const stageDir = dataRoot("staging", plan.id), staged = pu().join(stageDir, C.fileNameFor(e.akey));
    await io().makeDirectory(stageDir, { createAncestors: true, ignoreExisting: true });
    // 1. the whole file onto this computer first
    try {
      if ((await waitAtMost(io().copy(src, staged, { noOverwrite: true }), copyWait(e.size))) === TIMED_OUT) return { result: "waiting", reason: "source_timeout" };
    } catch (err) { return notFound(err) ? { result: "waiting", reason: "source_missing" } : { result: "failed", reason: "copy: " + String(err.message || err) }; }
    // 2. it must be exactly the file the manifest describes
    const h = await hashFile(staged);
    if (h.size !== e.size || h.sha256 !== e.sha256 || h.md5 !== e.md5) return { result: h.size < e.size ? "waiting" : "failed", reason: h.size < e.size ? "source_incomplete" : "checksum_differs" };
    if (!h.isPDF) return { result: "failed", reason: "not_a_pdf" };
    await io().setModificationTime(staged, e.mtimeMs);
    // 3. look at the attachment again, as it is now
    const rec = (await localAttachments({ agent: plan.agent, excludeKeys: plan.excludeKeys, onlyKeys: new Set([e.akey]) }))[0] || null;
    const d = C.decide([{ ...pick, source: "ok" }], await localState(rec, e), library);
    if (d.state !== "ready") return { result: "skipped", reason: d.reason || d.state };
    const target = targetOf(rec), dir = folderOf(rec.akey);
    if (!C.pathKit(storageRoot()).inside(target) || pu().parent(target) !== dir) return { result: "skipped", reason: "target_path_refused" };
    // 4. the intention goes to disk before the file does
    const base = { akey: e.akey, batch: pick.device + "/" + pick.batch, target, staged, size: e.size, sha256: e.sha256, md5: e.md5, mtimeMs: e.mtimeMs,
      syncState: rec.syncState, syncedHash: rec.syncedHash, syncedMtime: rec.syncedMtime };
    try { await journal(plan.id, { ...base, state: "prepared" }); } catch (err) { fail("写不了日志，停止：" + String(err.message || err), "journal_failed"); }
    if (syncing()) { await journal(plan.id, { akey: e.akey, state: "not_placed", reason: "sync_running" }); return { result: "skipped", reason: "sync_running" }; }
    await io().makeDirectory(dir, { createAncestors: false, ignoreExisting: true }); // never Zotero.Attachments.createDirectoryForItem(): it empties the folder first
    if (L._test?.beforeCommit) await L._test.beforeCommit({ akey: e.akey, target, staged });
    // 5. the operating system refuses this rename if anything is at the target
    let moved;
    try { moved = renameExcl(staged, target); }
    catch (err) { await journal(plan.id, { akey: e.akey, state: "not_placed", reason: String(err.message || err) }); throw err; }
    if (moved === "exists") { await journal(plan.id, { akey: e.akey, state: "not_placed", reason: "target_appeared" }); return { result: "skipped", reason: "target_appeared" }; }
    await journal(plan.id, { akey: e.akey, state: "committed" });
    // 6. read it back
    const back = await hashFile(target);
    if (back.sha256 !== e.sha256) { await journal(plan.id, { akey: e.akey, state: "uncertain", reason: "read_back_differs" }); return { result: "failed", reason: "read_back_differs" }; }
    await journal(plan.id, { akey: e.akey, state: "verified" });
    await refresh(rec);
    return { result: "placed" };
  }

  // ---- withdraw (window only; there is no tool for agents) ---------------------------
  // Moves the files one import placed into a folder that is kept for good. Only files that are provably still the ones we placed.
  this.lastWithdrawable = async function () {
    const js = await L.journals();
    for (let i = js.length - 1; i >= 0; i--) { const n = js[i].entries.filter((e) => e.state === "verified").length; if (n) return { plan: js[i].plan, time: js[i].time, files: n }; }
    return null;
  };
  this.withdraw = (planID, onProgress) => locked("撤回", async (me) => {
    if (!/^plan_[0-9a-f]{10}$/.test(String(planID))) fail("没有这个计划");
    const text = await io().readUTF8(journalFile(planID)), j = C.journalState(text);
    const todo = j.entries.filter((e) => e.state === "verified"), results = [];
    me.plan = planID;
    let n = 0;
    for (const rec of todo) {
      if (me.cancel) { results.push({ akey: rec.akey, result: "not_done", reason: "cancelled" }); continue; }
      step(me, `正在撤回 ${++n}/${todo.length}`, onProgress);
      try {
        const loc = (await localAttachments({ onlyKeys: new Set([rec.akey]) }))[0] || null;
        const samePath = !!loc && !!loc.filename && targetOf(loc) === rec.target;
        const st = samePath ? await statOrNull(rec.target) : null;
        const file = st && st.type === "regular" && !isLink(rec.target) ? { size: st.size, mtimeMs: st.lastModified, sha256: (await hashFile(rec.target)).sha256 } : null;
        const why = C.withdrawCheck(rec, { item: !!loc, trashed: !!loc?.trashed, samePath, file, syncState: loc?.syncState, syncedHash: loc?.syncedHash, syncedMtime: loc?.syncedMtime });
        if (why) { results.push({ akey: rec.akey, result: "kept", reason: why }); continue; }
        const destDir = dataRoot("withdrawn", planID, rec.akey), dest = pu().join(destDir, loc.filename);
        await io().makeDirectory(destDir, { createAncestors: true, ignoreExisting: true });
        await journal(planID, { akey: rec.akey, state: "withdraw_prepared", to: dest });
        const moved = renameExcl(rec.target, dest);
        if (moved === "exists") { await journal(planID, { akey: rec.akey, state: "verified", note: "withdraw refused: destination exists" }); results.push({ akey: rec.akey, result: "kept", reason: "withdrawn_copy_exists" }); continue; }
        await journal(planID, { akey: rec.akey, state: "withdrawn", to: dest });
        await refresh(loc);
        results.push({ akey: rec.akey, result: "withdrawn" });
      } catch (e) { results.push({ akey: rec.akey, result: "failed", reason: String(e.message || e) }); }
    }
    return { plan: planID, withdrawn: results.filter((r) => r.result === "withdrawn").length, of: todo.length, results: C.tally(results, (r) => r.result),
      reasons: C.tally(results.filter((r) => r.reason), (r) => r.reason), kept_in: dataRoot("withdrawn", planID), details: results };
  });

  // ---- automatic import (off unless the user ticks it in the window) ------------------------
  // When it is on: every ten minutes, shortly after Zotero starts and after each Zotero sync, the names in the
  // transfer folder and the small COMPLETE files are read. Only if another computer's batch is new, or files of an
  // earlier batch were still on their way (or their records had not been synced yet), a plan is made for those
  // attachments and its "ready" files are placed, by the same steps and checks as an import started by hand.
  const AUTO_MS = 10 * 60 * 1000, AUTO_FIRST_MS = 60 * 1000;
  let autoTimer = null, autoFirst = null, autoObserver = null, autoRunning = false, autoStopped = null;
  const autoFile = () => dataRoot("auto.json");
  this.autoEnabled = () => !!getPref("auto.watch");
  // The window's checkbox only
  this.setAutoWatch = function (on) { setPref("auto.watch", !!on); if (on) { autoStopped = null; startAuto(); L.autoCheck("switched_on"); } else stopAuto(); };
  function startAuto() {
    if (autoTimer) return;
    autoTimer = Cc["@mozilla.org/timer;1"].createInstance(Ci.nsITimer);
    autoTimer.initWithCallback({ notify: () => L.autoCheck("timer") }, AUTO_MS, Ci.nsITimer.TYPE_REPEATING_SLACK);
    autoFirst = setTimeoutCompat(() => L.autoCheck("startup"), AUTO_FIRST_MS);
    autoObserver = Zotero.Notifier.registerObserver({ notify: (event, type) => { if (type === "sync" && event === "finish") L.autoCheck("after_sync"); } }, ["sync"], "file-transfer", 50);
    // priority 50: ahead of the default (100). Zotero awaits each observer in turn, so a slow one before us would hold this back; ours returns at once.
  }
  function stopAuto() {
    autoTimer?.cancel(); autoTimer = null; autoFirst?.cancel(); autoFirst = null;
    if (autoObserver) { Zotero.Notifier.unregisterObserver(autoObserver); autoObserver = null; }
  }
  async function autoState() {
    try { const o = JSON.parse(await io().readUTF8(autoFile())); return { seen: o.seen || {}, open: Array.isArray(o.open) ? o.open.filter(C.isKey) : [], last: o.last || null }; }
    catch (e) { return { seen: {}, open: [], last: null }; }
  }
  this.autoInfo = async () => ({ enabled: L.autoEnabled(), ...(autoStopped ? { stopped_because: autoStopped } : {}), last: (await autoState()).last });
  this.autoCheck = async function (trigger) {
    if (!L.autoEnabled() || autoRunning || autoStopped || busy || syncing() || !L.folder() || !L.identityOrNull()) return { ran: false };
    autoRunning = true;
    try {
      const st = await autoState(), marked = (await scan({ light: true })).filter((b) => !b.mine && b.state === "marked");
      const isNew = (b) => st.seen[b.device + "/" + b.batch] !== b.manifestSha256;
      if (!marked.some(isNew) && !st.open.length) return { ran: false, nothing_new: true };
      const open = new Set(st.open);
      const view = await L.plan({ only: (complete) => { const keep = new Set(open);
        for (const b of complete) if (!b.mine && isNew(b)) for (const e of b.entries) keep.add(e.akey); return keep; } });
      const plan = plans.get(view.plan_id);
      const done = (view.counts.ready || 0) ? await L.apply(plan.id) : null;
      if (done?.stopped_because && done.stopped_because !== "sync_running" && done.stopped_because !== "cancelled") autoStopped = done.stopped_because;
      // still open: not here yet (the cloud drive, or Zotero's data sync), or not reached this time
      const stillOpen = new Set(plan.rows.filter((r) => r.state === "waiting" || r.state === "no_record").map((r) => r.akey));
      for (const r of plan.result?.results || []) if (r.result === "waiting" || r.result === "not_done" || r.reason === "sync_running") stillOpen.add(r.akey);
      for (const m of plan.manifests) { const i = m.lastIndexOf(":"); st.seen[m.slice(0, i)] = m.slice(i + 1); }
      const placed = done?.placed || 0;
      const last = placed || !st.last ? { time: nowISO(), trigger, placed, still_open: stillOpen.size, plan: plan.id } : { ...st.last, still_open: stillOpen.size };
      await io().makeDirectory(dataRoot(), { createAncestors: true, ignoreExisting: true });
      await io().writeUTF8(autoFile(), JSON.stringify({ seen: st.seen, open: [...stillOpen], last }), { tmpPath: autoFile() + ".tmp" });
      if (placed) {
        await io().writeUTF8(dataRoot("auto-log.jsonl"), JSON.stringify({ time: nowISO(), trigger, plan: plan.id, placed, still_open: stillOpen.size }) + "\n", { mode: "appendOrCreate" });
        try { const pw = new Zotero.ProgressWindow(); pw.changeHeadline("文件搬运"); pw.addDescription(`自动挂回了 ${placed} 个 PDF` + (stillOpen.size ? `，还有 ${stillOpen.size} 个在等` : "")); pw.show(); pw.startCloseTimer(8000); } catch (e) {}
      }
      return { ran: true, placed, still_open: stillOpen.size, plan: plan.id };
    } catch (e) { Zotero.logError(e); return { ran: false, error: String(e.message || e) }; }
    finally { autoRunning = false; }
  };

  // ---- status ----------------------------------------------------------------------
  this.bridge = function () {
    const listed = String(Zotero.Prefs.get("extensions.zotero-claude-bridge.extensions", true) || "").split(/[\s,]+/).includes(ID);
    return { installed: !!Zotero.ClaudeBridge, listed, connected: !!Zotero.ClaudeBridge && listed };
  };
  async function leftovers() {
    const dir = dataRoot("staging"); let n = 0;
    if (!(await statOrNull(dir))) return 0;
    for (const d of await io().getChildren(dir)) { try { n += (await io().getChildren(d)).length; } catch (e) {} }
    return n;
  }
  this.status = async function ({ agent = false } = {}) {
    const out = { version, device: L.device(), account_known: !!L.identityOrNull(), folder: { registered: !!L.folder(), path: L.folder() || null, reachable: false },
      busy: L.busy(), no_overwrite_check: selfTested ? "passed" : "not_run_yet: it runs by itself at the start of the first import after Zotero starts; nothing to do beforehand", local: await L.inventory({ agent }), batches: [], interrupted: [], staging_leftovers: await leftovers(), auto_import: await L.autoInfo(), ai_entry: L.bridge() };
    if (L.folder()) {
      try {
        const bs = await scan({ withEntries: false });
        out.folder.reachable = true;
        out.batches = bs.map((b) => ({ batch: b.device + "/" + b.batch, from_this_computer: b.mine, state: b.state, files: b.files, bytes: b.bytes, ...(b.errors.length ? { errors: b.errors.slice(0, 3) } : {}) }));
      } catch (e) { out.folder.error = String(e.message || e); }
    }
    for (const j of await L.journals()) if (j.interrupted.length) out.interrupted.push({ plan: j.plan, time: j.time, files: j.interrupted });
    if (out.interrupted.length) out.interrupted_note = "上次有操作中途停了，这些文件的状态无法自动确认。不会自动续做，请用户在 Zotero 里查看。";
    return out;
  };
};
