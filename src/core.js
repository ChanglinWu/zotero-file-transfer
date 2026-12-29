/* Pure logic: no Zotero and no file access, so it runs in Node for tests. */
var FileTransferCore = (function () {
  const KEY = /^[A-Z0-9]{8}$/;
  const DEVICE = /^[0-9a-f]{8}$/;
  const BATCH = /^\d{8}T\d{6}Z-[0-9a-f]{4}$/;
  const SHA256 = /^[0-9a-f]{64}$/, MD5 = /^[0-9a-f]{32}$/;
  const LIBRARY = /^u[1-9]\d{0,15}$/;
  const PDF = "application/pdf";
  const MTIME_TOLERANCE_MS = 2000;
  // Files Zotero itself keeps next to an attachment, and what the two operating systems drop into a
  // folder the user has opened. Anything else in an attachment folder stops an import.
  const SIDE_FILES = new Set([".zotero-ft-cache", ".zotero-ft-info", ".zotero-ft-unprocessed", ".zotero-pdf-state",
    ".zotero-reader-state", ".zotero-sdt-cache", ".DS_Store", "Thumbs.db", "desktop.ini"]);
  // Zotero.Sync.Storage.Local.SYNC_STATE_*
  const SYNC = { TO_UPLOAD: 0, TO_DOWNLOAD: 1, IN_SYNC: 2, FORCE_UPLOAD: 3, FORCE_DOWNLOAD: 4, IN_CONFLICT: 5 };
  const SYNC_NAME = ["to_upload", "to_download", "in_sync", "force_upload", "force_download", "in_conflict"];

  // ---- paths (from the bridge plugin's pathKit: Windows paths arrive with either slash and with the
  // drive letter in either case, and the file system ignores case) ----
  function pathKit(root) {
    const win = /^[A-Za-z]:[\\/]/.test(root) || root.startsWith("\\\\");
    const norm = (raw) => {
      let s = String(raw || "").trim();
      if (win) {
        s = s.replace(/\//g, "\\");
        if (/^[a-z]:/.test(s)) s = s[0].toUpperCase() + s.slice(1);
      }
      return s;
    };
    const sep = win ? "\\" : "/";
    const r = norm(root).replace(/[\\/]+$/, "");
    const fold = (s) => (win ? s.toLowerCase() : s);
    const abs = (s) => (win ? /^[A-Za-z]:\\/.test(s) || s.startsWith("\\\\") : s.startsWith("/"));
    const clean = (s) => !/(^|[\\/])\.\.?([\\/]|$)/.test(s) && !s.includes("\0"); // no "." or ".." parts
    const inside = (raw) => { const s = norm(raw); return abs(s) && clean(s) && fold(s).startsWith(fold(r) + sep); };
    const same = (a, b) => fold(norm(a).replace(/[\\/]+$/, "")) === fold(norm(b).replace(/[\\/]+$/, ""));
    const join = (...parts) => [r, ...parts].join(sep);
    return { win, norm, abs, inside, same, join, sep, root: r };
  }
  // "\\?\" lifts the 260-character limit of the Windows API for absolute paths
  function winLongPath(p) {
    if (p.startsWith("\\\\?\\")) return p;
    if (/^[A-Za-z]:\\/.test(p)) return "\\\\?\\" + p;
    if (p.startsWith("\\\\")) return "\\\\?\\UNC\\" + p.slice(2);
    return p;
  }

  // ---- names ----
  const pad = (n, w = 2) => String(n).padStart(w, "0");
  function batchName(date, rand4) {
    const d = date;
    return `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}T${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}Z-${rand4}`;
  }
  const isKey = (s) => typeof s === "string" && KEY.test(s);
  const isDevice = (s) => typeof s === "string" && DEVICE.test(s);
  const isBatch = (s) => typeof s === "string" && BATCH.test(s);
  const fileNameFor = (akey) => akey + ".pdf"; // the only name a batch file may have
  const libraryOf = (userID) => (Number.isInteger(userID) && userID > 0 ? "u" + userID : null);

  // ---- manifest ----
  const FIELDS = ["akey", "parentKey", "library", "filename", "size", "sha256", "md5", "mtimeMs", "contentType"];
  function checkEntry(e) {
    if (!e || typeof e !== "object" || Array.isArray(e)) return "not an object";
    if (!isKey(e.akey)) return "bad akey";
    if (e.parentKey !== null && !isKey(e.parentKey)) return "bad parentKey";
    if (typeof e.library !== "string" || !LIBRARY.test(e.library)) return "bad library";
    // the original name is only compared with the local record, never used as a path; still refuse odd ones
    if (typeof e.filename !== "string" || !e.filename || e.filename.length > 255 || /[\\/\0]/.test(e.filename) || e.filename === "." || e.filename === "..") return "bad filename";
    if (!Number.isSafeInteger(e.size) || e.size < 1) return "bad size";
    if (typeof e.sha256 !== "string" || !SHA256.test(e.sha256)) return "bad sha256";
    if (typeof e.md5 !== "string" || !MD5.test(e.md5)) return "bad md5";
    if (!Number.isSafeInteger(e.mtimeMs) || e.mtimeMs < 1) return "bad mtimeMs";
    if (e.contentType !== PDF) return "not a PDF";
    return null;
  }
  function manifestLine(e) {
    const o = {}; for (const k of FIELDS) o[k] = e[k];
    const bad = checkEntry(o); if (bad) throw new Error("manifest entry: " + bad);
    return JSON.stringify(o);
  }
  const manifestText = (entries) => entries.map(manifestLine).join("\n") + "\n";
  // Outside input: every line is checked, unknown fields are dropped, a key may occur once.
  function parseManifest(text) {
    const entries = [], errors = [], seen = new Set();
    String(text).split(/\r?\n/).forEach((line, i) => {
      if (!line.trim()) return;
      let o; try { o = JSON.parse(line); } catch (e) { errors.push(`line ${i + 1}: not JSON`); return; }
      const bad = checkEntry(o); if (bad) { errors.push(`line ${i + 1}: ${bad}`); return; }
      if (seen.has(o.akey)) { errors.push(`line ${i + 1}: ${o.akey} twice`); return; }
      seen.add(o.akey);
      const e = {}; for (const k of FIELDS) e[k] = o[k];
      entries.push(e);
    });
    return { entries, errors };
  }
  const completeText = (o) => JSON.stringify({ format: 1, manifestSha256: o.manifestSha256, files: o.files, bytes: o.bytes, created: o.created }) + "\n";
  function parseComplete(text) {
    let o; try { o = JSON.parse(text); } catch (e) { return null; }
    if (!o || o.format !== 1 || typeof o.manifestSha256 !== "string" || !SHA256.test(o.manifestSha256) || !Number.isSafeInteger(o.files) || o.files < 0) return null;
    return { manifestSha256: o.manifestSha256, files: o.files, bytes: Number.isSafeInteger(o.bytes) ? o.bytes : 0, created: typeof o.created === "string" ? o.created : "" };
  }

  const mtimeSame = (a, b) => Math.abs(a - b) <= MTIME_TOLERANCE_MS;

  // ---- the import decision for one attachment key ----
  // cands: [{ batch, device, entry, source: "ok" | "waiting" }] from every complete batch that names this key.
  // local: null (no such attachment here) or
  //   { storedPDF, trashed, excluded: null | "no-agent" | "agent:wrong-file" | "listed", parentKey, filename, syncState, syncedHash,
  //     file: null | { size, sha256 }, folder: { exists, strangers: [names] } }
  // Returns { state, reason?, pick? }. Only "ready" is ever written.
  function decide(cands, local, myLibrary) {
    const mine = cands.filter((c) => c.entry.library === myLibrary);
    if (!mine.length) return { state: "skipped", reason: "other_library" };
    if (new Set(mine.map((c) => c.entry.sha256)).size > 1) return { state: "skipped", reason: "batches_disagree" };
    const e = mine[0].entry;
    if (!local) return { state: "no_record" };
    if (!local.storedPDF) return { state: "skipped", reason: "not_a_stored_pdf" };
    if (local.trashed) return { state: "skipped", reason: "in_trash" };
    if (local.excluded) return { state: "excluded", reason: local.excluded };
    if (local.file) return local.file.size === e.size && local.file.sha256 === e.sha256 ? { state: "same" } : { state: "different" };
    if ((local.parentKey || null) !== e.parentKey) return { state: "skipped", reason: "parent_differs" };
    if (local.filename !== e.filename) return { state: "skipped", reason: "filename_differs" };
    // "in sync" without a file: Zotero looked for the file on the server and found none. "to download": the item data from
    // Zotero's server names a file that has not arrived here. Both are the gap this plugin fills. With the file in place and its
    // modification time restored, Zotero's own download step sees a matching file and skips it (webdav.js, zfs.js).
    // Waiting for upload, forced states and conflicts are left alone.
    if (local.syncState !== SYNC.IN_SYNC && local.syncState !== SYNC.TO_DOWNLOAD) return { state: "skipped", reason: "sync_state_" + (SYNC_NAME[local.syncState] || local.syncState) };
    if (local.syncedHash && local.syncedHash !== e.md5) return { state: "skipped", reason: "synced_hash_differs" };
    // the MD5 that Zotero's server gave for this attachment's file, if it gave one
    if (local.serverHash && local.serverHash !== e.md5) return { state: "skipped", reason: "server_expects_another_file" };
    if (local.folder.strangers.length) return { state: "skipped", reason: "folder_has_other_files" };
    const ok = mine.filter((c) => c.source === "ok");
    if (!ok.length) return { state: "waiting" };
    return { state: "ready", pick: ok[ok.length - 1] }; // all picks are byte-identical; take the newest batch
  }

  // May a file we placed be moved out again? now: the attachment and file as they are, rec: the journal line.
  function withdrawCheck(rec, now) {
    if (rec.state !== "verified") return "not_verified_in_journal";
    if (!now.item) return "attachment_gone";
    if (now.trashed) return "attachment_in_trash";
    if (!now.samePath) return "path_changed";
    if (!now.file) return "file_gone";
    if (now.file.size !== rec.size) return "size_changed";
    if (!mtimeSame(now.file.mtimeMs, rec.mtimeMs)) return "mtime_changed";
    // "to upload" only means Zotero has noticed the file; a changed synced hash or time means it went up or came down
    if ((now.syncState !== rec.syncState && now.syncState !== SYNC.TO_UPLOAD) || (now.syncedHash || null) !== (rec.syncedHash || null) ||
        (now.syncedMtime || null) !== (rec.syncedMtime || null)) return "zotero_synced_it_since";
    if (now.file.sha256 !== rec.sha256) return "content_changed";
    return null;
  }

  // Last journal state per attachment key. Lines that cannot be read are counted, not guessed.
  function journalState(text) {
    const byKey = new Map(); let bad = 0, head = null;
    for (const line of String(text).split(/\r?\n/)) {
      if (!line.trim()) continue;
      let o; try { o = JSON.parse(line); } catch (e) { bad++; continue; }
      if (o.plan && !o.akey) { head = o; continue; }
      if (!isKey(o.akey) || typeof o.state !== "string") { bad++; continue; }
      byKey.set(o.akey, { ...(byKey.get(o.akey) || {}), ...o });
    }
    return { head, entries: [...byKey.values()], bad };
  }
  const INTERRUPTED = new Set(["prepared", "committed", "withdraw_prepared"]);

  function page(rows, a = {}, max = 200) {
    const o = Math.max(0, a.offset || 0), n = Math.min(max, Math.max(1, a.limit || 50));
    return { total: rows.length, offset: o, rows: rows.slice(o, o + n), ...(o + n < rows.length ? { next_offset: o + n } : {}) };
  }
  const tally = (rows, f) => rows.reduce((o, r) => { const k = f(r); o[k] = (o[k] || 0) + 1; return o; }, {});

  return { KEY, PDF, SIDE_FILES, SYNC, SYNC_NAME, MTIME_TOLERANCE_MS, INTERRUPTED, pathKit, winLongPath, batchName, isKey, isDevice, isBatch, fileNameFor, libraryOf,
    checkEntry, manifestLine, manifestText, parseManifest, completeText, parseComplete, mtimeSame, decide, withdrawCheck, journalState, page, tally };
})();
if (typeof module !== "undefined") module.exports = FileTransferCore;
