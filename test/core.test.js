const test = require("node:test"), a = require("node:assert/strict"), C = require("../src/core.js");
const E = (o = {}) => ({ akey: "ABCD2345", parentKey: "PARENT22", library: "u42", filename: "Wang 2020.pdf", size: 1000, sha256: "a".repeat(64), md5: "b".repeat(32), mtimeMs: 1700000000123, contentType: "application/pdf", ...o });
const L = (o = {}) => ({ storedPDF: true, trashed: false, excluded: null, parentKey: "PARENT22", filename: "Wang 2020.pdf", syncState: 2, syncedHash: null, file: null, folder: { exists: true, strangers: [] }, ...o });
const cand = (o = {}, source = "ok", batch = "20261229T010203Z-abcd") => ({ batch, device: "0123abcd", entry: E(o), source });
const d = (local, cands = [cand()]) => C.decide(cands, local, "u42");

test("path kit, macOS", () => {
  const k = C.pathKit("/Users/x/Library/CloudStorage/GoogleDrive-a/My Drive/ZT/");
  a.equal(k.win, false); a.equal(k.root, "/Users/x/Library/CloudStorage/GoogleDrive-a/My Drive/ZT");
  a.ok(k.inside(k.join("0123abcd", "b", "files", "ABCD2345.pdf")));
  for (const p of [k.root, k.root + "x/a", "/Users/x", k.root + "/../a", k.root + "/a/../../b", "relative/a", k.root.toUpperCase() + "/a", k.root + "/a\0b"]) a.equal(k.inside(p), false, p);
});
test("path kit, Windows: drive letter case, either slash, case-insensitive, outside the home folder", () => {
  const k = C.pathKit("g:/My Drive/ZT");
  a.equal(k.win, true); a.equal(k.root, "G:\\My Drive\\ZT"); a.equal(k.sep, "\\");
  for (const p of ["G:\\My Drive\\ZT\\dev\\b", "g:/my drive/zt/dev/b", "G:/MY DRIVE/ZT/x.pdf"]) a.ok(k.inside(p), p);
  for (const p of ["G:\\My Drive\\ZT", "G:\\My Drive\\ZTx\\a", "C:\\My Drive\\ZT\\a", "G:\\My Drive\\ZT\\..\\a", "G:\\My Drive\\ZT\\a\\..\\..\\b", "My Drive\\ZT\\a"]) a.equal(k.inside(p), false, p);
  a.ok(k.same("g:/my drive/zt/", "G:\\My Drive\\ZT")); a.ok(C.pathKit("\\\\nas\\share\\ZT").inside("\\\\NAS\\share\\zt\\a"));
  a.equal(k.join("d", "f.pdf"), "G:\\My Drive\\ZT\\d\\f.pdf");
});
test("long Windows paths", () => {
  a.equal(C.winLongPath("C:\\Users\\x\\Zotero\\storage\\ABCD2345\\a.pdf"), "\\\\?\\C:\\Users\\x\\Zotero\\storage\\ABCD2345\\a.pdf");
  a.equal(C.winLongPath("\\\\nas\\s\\a"), "\\\\?\\UNC\\nas\\s\\a"); a.equal(C.winLongPath("\\\\?\\C:\\a"), "\\\\?\\C:\\a");
});
test("names", () => {
  a.equal(C.batchName(new Date(Date.UTC(2026, 11, 29, 1, 2, 3)), "abcd"), "20261229T010203Z-abcd");
  a.ok(C.isBatch("20261229T010203Z-abcd")); a.ok(!C.isBatch("../x")); a.ok(!C.isBatch("20261229T010203Z-abcd.partial"));
  a.ok(C.isDevice("0123abcd")); a.ok(!C.isDevice("0123ABCD")); a.ok(!C.isDevice(".."));
  a.ok(C.isKey("ABCD2345")); for (const k of ["abcd2345", "ABCD234", "ABCD23456", "../ABCD2", "ABCD/345", 5, null]) a.ok(!C.isKey(k), String(k));
  a.equal(C.libraryOf(42), "u42"); for (const u of [0, false, null, undefined, "42", -1, 1.5]) a.equal(C.libraryOf(u), null);
});
test("manifest round trip, no titles or paths", () => {
  const text = C.manifestText([E(), E({ akey: "ZZZZ9999", parentKey: null, title: "secret", path: "/Users/x" })]);
  a.ok(!text.includes("secret") && !text.includes("/Users"));
  const p = C.parseManifest(text.replace(/\n/g, "\r\n")); // a Windows editor or client may change line ends
  a.equal(p.errors.length, 0); a.equal(p.entries.length, 2); a.equal(p.entries[1].parentKey, null); a.deepEqual(p.entries[0], E());
});
test("manifest is outside input: bad lines are refused one by one", () => {
  const bad = [{ akey: "../../etc" }, { akey: "abcd2345" }, { filename: "a/b.pdf" }, { filename: "..\\b.pdf" }, { filename: ".." }, { filename: "" }, { size: 0 }, { size: "10" }, { sha256: "A".repeat(64) }, { sha256: "abc" },
    { md5: "x" }, { mtimeMs: 1.5 }, { library: "u0" }, { library: "g12" }, { library: 42 }, { contentType: "text/html" }, { parentKey: "bad" }];
  for (const b of bad) a.ok(C.checkEntry(E(b)), JSON.stringify(b));
  a.throws(() => C.manifestLine(E({ akey: "x" })));
  const p = C.parseManifest([JSON.stringify(E()), "not json", JSON.stringify(E()), JSON.stringify(E({ akey: "ZZZZ9999", size: -1 })), "[1]", "null", ""].join("\n"));
  a.equal(p.entries.length, 1); a.equal(p.errors.length, 5); a.match(p.errors[1], /twice/);
});
test("COMPLETE", () => {
  const t = C.completeText({ manifestSha256: "c".repeat(64), files: 3, bytes: 99, created: "2026-12-29T00:00:00Z" });
  a.deepEqual(C.parseComplete(t), { manifestSha256: "c".repeat(64), files: 3, bytes: 99, created: "2026-12-29T00:00:00Z" });
  for (const x of ["", "{}", "x", JSON.stringify({ format: 2, manifestSha256: "c".repeat(64), files: 1 }), JSON.stringify({ format: 1, manifestSha256: "zz", files: 1 })]) a.equal(C.parseComplete(x), null);
});
test("decide: the main case, in sync without a file", () => {
  const r = d(L()); a.equal(r.state, "ready"); a.equal(r.pick.batch, "20261229T010203Z-abcd");
  a.equal(d(L({ folder: { exists: false, strangers: [] } })).state, "ready");
  a.equal(d(L({ syncedHash: "b".repeat(32) })).state, "ready");
  a.equal(d(L({ syncState: 1 })).state, "ready"); // Zotero still waits to download it: the same gap
  a.equal(d(L({ syncState: 1, serverHash: "b".repeat(32) })).state, "ready");
});
test("decide: everything else is left alone", () => {
  a.deepEqual(d(null), { state: "no_record" });
  a.equal(d(L({ file: { size: 1000, sha256: "a".repeat(64) } })).state, "same");
  a.equal(d(L({ file: { size: 1000, sha256: "f".repeat(64) } })).state, "different");
  a.equal(d(L({ file: { size: 999, sha256: "a".repeat(64) } })).state, "different");
  a.deepEqual(d(L({ excluded: "agent:wrong-file" })), { state: "excluded", reason: "agent:wrong-file" });
  a.deepEqual(d(L({ excluded: "no-agent" })), { state: "excluded", reason: "no-agent" });
  const why = (o, c) => d(L(o), c).reason;
  a.equal(why({ storedPDF: false }), "not_a_stored_pdf"); a.equal(why({ trashed: true }), "in_trash");
  a.equal(why({ parentKey: "OTHER222" }), "parent_differs"); a.equal(why({ parentKey: null }), "parent_differs"); a.equal(why({ filename: "x.pdf" }), "filename_differs");
  a.equal(why({ syncState: 0 }), "sync_state_to_upload"); a.equal(why({ syncState: 3 }), "sync_state_force_upload"); a.equal(why({ syncState: 5 }), "sync_state_in_conflict");
  a.equal(why({ syncState: 4 }), "sync_state_force_download");
  a.equal(why({ syncState: 1, serverHash: "9".repeat(32) }), "server_expects_another_file"); a.equal(why({ serverHash: "9".repeat(32) }), "server_expects_another_file");
  a.equal(why({ syncedHash: "9".repeat(32) }), "synced_hash_differs"); a.equal(why({ folder: { exists: true, strangers: ["other.pdf"] } }), "folder_has_other_files");
  a.equal(why({}, [cand({ library: "u7" })]), "other_library");
  a.equal(d(L(), [cand({}, "waiting")]).state, "waiting");
});
test("decide: several batches", () => {
  a.equal(d(L(), [cand({}, "ok", "20261201T000000Z-0001"), cand({ sha256: "e".repeat(64) }, "ok", "20261202T000000Z-0002")]).reason, "batches_disagree");
  a.equal(d(L(), [cand({}, "ok", "20261201T000000Z-0001"), cand({}, "waiting", "20261202T000000Z-0002")]).pick.batch, "20261201T000000Z-0001");
  a.equal(d(L(), [cand({ library: "u7", sha256: "e".repeat(64) }), cand()]).state, "ready"); // another account's batch does not count
  a.equal(d(L({ excluded: "listed" }), [cand()]).state, "excluded");
});
test("withdraw only what is still ours", () => {
  const rec = { state: "verified", size: 10, mtimeMs: 1700000000000, sha256: "a".repeat(64), syncState: 2, syncedHash: null, syncedMtime: null };
  const now = (o = {}) => ({ item: true, trashed: false, samePath: true, file: { size: 10, mtimeMs: 1700000000900, sha256: "a".repeat(64) }, syncState: 2, syncedHash: null, syncedMtime: null, ...o });
  a.equal(C.withdrawCheck(rec, now()), null); a.equal(C.withdrawCheck(rec, now({ syncState: 0 })), null);
  a.equal(C.withdrawCheck({ ...rec, state: "committed" }, now()), "not_verified_in_journal"); a.equal(C.withdrawCheck({ ...rec, state: "withdrawn" }, now()), "not_verified_in_journal");
  a.equal(C.withdrawCheck(rec, now({ item: false })), "attachment_gone"); a.equal(C.withdrawCheck(rec, now({ samePath: false })), "path_changed"); a.equal(C.withdrawCheck(rec, now({ file: null })), "file_gone");
  a.equal(C.withdrawCheck(rec, now({ file: { size: 10, mtimeMs: 1700000009000, sha256: "a".repeat(64) } })), "mtime_changed");
  a.equal(C.withdrawCheck(rec, now({ file: { size: 10, mtimeMs: 1700000000000, sha256: "b".repeat(64) } })), "content_changed");
  // Zotero downloaded a byte-identical file later: the synced hash and time are set, so it is no longer ours
  a.equal(C.withdrawCheck(rec, now({ syncedHash: "b".repeat(32), syncedMtime: 1700000000000 })), "zotero_synced_it_since"); a.equal(C.withdrawCheck(rec, now({ syncState: 5 })), "zotero_synced_it_since");
});
test("journal: last state per key, broken lines counted", () => {
  const j = C.journalState(['{"plan":"p1","time":"t"}', '{"akey":"ABCD2345","state":"prepared","sha256":"x"}', '{"akey":"ABCD2345","state":"verified"}', '{"akey":"ZZZZ9999","state":"prepared"}', "{broken", '{"akey":"bad","state":"x"}'].join("\n"));
  a.equal(j.head.plan, "p1"); a.equal(j.bad, 2); a.deepEqual(j.entries.map((e) => [e.akey, e.state, e.sha256]), [["ABCD2345", "verified", "x"], ["ZZZZ9999", "prepared", undefined]]);
  a.ok(C.INTERRUPTED.has("prepared") && !C.INTERRUPTED.has("verified"));
});
test("paging", () => { const p = C.page([1, 2, 3, 4, 5], { limit: 2, offset: 2 }); a.deepEqual(p.rows, [3, 4]); a.equal(p.next_offset, 4); a.equal(C.page([1], {}).next_offset, undefined); });
test("the plugin's code has no call that deletes, trashes or overwrites", () => {
  const fs = require("node:fs"), path = require("node:path"), root = path.join(__dirname, "..");
  const files = ["bootstrap.js", "src/core.js", "src/transfer.js", "src/agent.js", "content/transfer.js"];
  // file and folder removal, item removal and trash, and the Zotero helper that empties an attachment folder (it may be named in a comment only)
  const banned = [/\bIOUtils\.remove\b/, /io\(\)\.remove\b/, /\.remove\s*\(\s*(true|false)\s*\)/, /removeDir|removeFile|OS\.File\.remove/, /\.erase(Tx)?\s*\(/, /\.deleted\s*=/, /Zotero\.Items\.trash|moveToTrash|emptyTrash/,
    /createDirectoryForItem\s*\((?![^)]*\):)/, /MOVEFILE_REPLACE_EXISTING\s*[|=]/, /attachmentSync(State|edHash|edModificationTime)\s*=[^=]/, /UPDATE |DELETE FROM|INSERT INTO/];
  for (const f of files) {
    const code = fs.readFileSync(path.join(root, f), "utf8").split("\n").filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).map((l) => l.replace(/\/\/.*$/, "")).join("\n");
    for (const re of banned) a.equal(re.test(code), false, `${f}: ${re}`);
  }
  // the only removals: this plugin's own menu item, its entry in the bridge's Map, and entries of two Maps in memory
  const all = files.map((f) => fs.readFileSync(path.join(root, f), "utf8")).join("\n");
  const allowed = ["getElementById(MENU)?.remove()", "ClaudeBridgeExtensions?.delete(ID)", "plans.delete(pid)", "byKey.delete(key)"];
  let rest = all; for (const x of allowed) { a.ok(rest.includes(x), x); rest = rest.split(x).join(""); }
  a.equal(/\.(remove|delete)\(/.test(rest), false);
});
