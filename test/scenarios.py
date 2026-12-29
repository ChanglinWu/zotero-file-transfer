#!/usr/bin/env python3
"""Scenario tests in two real Zotero instances on the RAM disk (A exports, B imports), with a local folder as the cloud drive.
Start them first:  ZFLAGS=-headless BRIDGE_XPI=…/zotero-claude-bridge-0.9.6.xpi test/zotero.sh start A 23291   (and B 23292)
Then:              python test/scenarios.py
Both data directories must be new and empty. Never run against a real library: the driver refuses anything off the RAM disk."""
import hashlib, json, os, sys, time, urllib.request
sys.path.insert(0, os.path.dirname(__file__))
from ev import ev

A, B = 23291, 23292
R = "/private/tmp/pl-ram/zft"
RUN = os.environ.get("RUN", "")   # test/run.sh starts fresh instances A$RUN and B$RUN for every run
CLOUD = R + "/cloud" + RUN
UID = 4242
os.makedirs(CLOUD, exist_ok=True)
passed = failed = 0

def check(name, ok, extra=""):
    global passed, failed
    if ok: passed += 1; print("  ok  ", name)
    else: failed += 1; print("  FAIL", name, extra)

def eq(name, got, want):
    norm = lambda x: json.loads(json.dumps(x, default=repr))   # tuples and lists compare alike
    check(name, norm(got) == norm(want), f"\n        got  {json.dumps(got, ensure_ascii=False, default=repr)}\n        want {json.dumps(want, ensure_ascii=False, default=repr)}")

def mcp(port, tool, args=None):
    def rpc(method, params=None, id=1):
        body = {"jsonrpc": "2.0", "method": method, **({"id": id} if id is not None else {}), **({"params": params} if params is not None else {})}
        req = urllib.request.Request(f"http://127.0.0.1:{port}/claude-bridge/mcp", json.dumps(body).encode(), {"Content-Type": "application/json", "Accept": "application/json, text/event-stream"})
        with urllib.request.urlopen(req, timeout=120) as r:
            raw = r.read().decode(); return json.loads(raw) if raw else None
    if tool == "tools/list": return rpc("tools/list")["result"]["tools"]
    r = rpc("tools/call", {"name": tool, "arguments": args or {}})["result"]
    text = "\n".join(c.get("text", "") for c in r.get("content", []))
    if r.get("isError"): return {"error": text}
    return json.loads(text)

def js_err(port, code, args=None):
    try: ev(port, code, args); return ""
    except RuntimeError as e: return str(e).split("\n")[0]

def pdf(label): return ("%PDF-1.4\n% " + label + "\n" + "x" * 300 + "\n%%EOF\n").encode()
def sha(b): return hashlib.sha256(b).hexdigest()
def md5(b): return hashlib.md5(b).hexdigest()
def pkey(k): return "Z" + k[1:]

HELP = r"""
const S = PathUtils.join(Zotero.DataDirectory.dir, "storage"), lib = Zotero.Libraries.userLibraryID;
Zotero.__t = {
  async parent(key, tags) {
    let it = Zotero.Items.getByLibraryAndKey(lib, key);
    if (!it) { it = new Zotero.Item(); it.libraryID = lib; it.key = key; await it.loadPrimaryData(); // the way Zotero's sync makes an item with a given key
      it.fromJSON({ key, version: 0, itemType: "journalArticle", title: "Secret title " + key, tags: (tags || []).map((tag) => ({ tag })) }); await it.saveTx(); }
    return it.id;
  },
  async att(o) {
    const pid = await this.parent(o.parent, o.parentTags);
    const a = new Zotero.Item(); a.libraryID = lib; a.key = o.key; await a.loadPrimaryData();
    a.fromJSON({ key: o.key, version: 0, itemType: "attachment", parentItem: o.parent, linkMode: "imported_file", contentType: "application/pdf", filename: o.filename, title: "PDF", tags: (o.tags || []).map((tag) => ({ tag })) });
    await a.saveTx();
    if (o.syncState) { a.attachmentSyncState = o.syncState; await a.saveTx({ skipAll: true }); }
    if (o.cacheMd5) await Zotero.Sync.Data.Local.saveCacheObject("item", lib, { key: o.key, version: 7, itemType: "attachment", md5: o.cacheMd5, mtime: 1700000000000 }); // what Zotero keeps of the server's item data
    if (o.hash) { a.attachmentSyncedHash = o.hash; a.attachmentSyncedModificationTime = 1700000000000; await a.saveTx({ skipAll: true }); }
    const dir = PathUtils.join(S, o.key);
    if (o.folder || o.content !== undefined || o.extra) await IOUtils.makeDirectory(dir, { ignoreExisting: true });
    if (o.content !== undefined) await IOUtils.write(PathUtils.join(dir, o.filename), new Uint8Array(o.content));
    for (const [n, c] of Object.entries(o.extra || {})) await IOUtils.writeUTF8(PathUtils.join(dir, n), c);
    if (o.annotation) { const an = new Zotero.Item("annotation"); an.libraryID = lib; an.parentID = a.id; an.annotationType = "highlight"; an.annotationText = "marked"; an.annotationColor = "#ffd400";
      an.annotationSortIndex = "00000|000000|00000"; an.annotationPosition = JSON.stringify({ pageIndex: 0, rects: [[0, 0, 1, 1]] }); await an.saveTx(); }
    await a.fileExists();
    return a.id;
  },
  async file(key, name) { const p = PathUtils.join(S, key, name); if (!(await IOUtils.exists(p))) return null; const st = await IOUtils.stat(p);
    return { sha: await Zotero.Utilities.Internal.md5Async(p), size: st.size, mtime: st.lastModified }; },
  async rec(key) { const a = Zotero.Items.getByLibraryAndKey(lib, key); if (!a) return null;
    return { syncState: a.attachmentSyncState, hash: a.attachmentSyncedHash, mtime: a.attachmentSyncedModificationTime, cached: a.fileExistsCached(), annotations: a.getAnnotations().length, deleted: a.deleted }; },
  async allFiles() { const out = {}; for (const d of await IOUtils.getChildren(S)) { let st = await IOUtils.stat(d); if (st.type !== "directory") continue;
      for (const f of await IOUtils.getChildren(d)) { st = await IOUtils.stat(f); if (st.type === "regular") out[f.slice(S.length + 1)] = (await Zotero.Utilities.Internal.md5Async(f)) + ":" + st.lastModified; } } return out; },
  async allRecs() { const rows = await Zotero.DB.queryAsync("SELECT I.key AS k, syncState AS s, storageHash AS h, storageModTime AS m FROM itemAttachments JOIN items I USING (itemID)"); return rows.map((r) => [r.k, r.s, r.h, r.m].join("|")).sort(); },
  async items() { return (await Zotero.DB.valueQueryAsync("SELECT COUNT(*) FROM items")) + "/" + (await Zotero.DB.valueQueryAsync("SELECT COUNT(*) FROM deletedItems")); },
};
"""
for p in (A, B): ev(p, HELP)
att = lambda port, **o: ev(port, "return Zotero.__t.att(args)", {**o, "content": list(o["content"])} if "content" in o else o)
T = "Zotero.FileTransfer"

print("0. refusals before anything is set up")
check("A is an empty test library", ev(A, "return Zotero.DataDirectory.dir").startswith(R) and ev(B, "return Zotero.DataDirectory.dir").startswith(R))
eq("no sync account: export refused", "同步账户" in js_err(A, f"await {T}.exportFiles({{scope:'all'}})"), True)
eq("no sync account: plan refused", "同步账户" in js_err(B, f"await {T}.plan({{}})"), True)
eq("no sync account: MCP export refused", "同步账户" in mcp(A, "transfer_export", {"scope": "all"}).get("error", ""), True)
for p in (A, B): ev(p, f"await Zotero.Users.setCurrentUserID({UID})")
eq("no folder registered: export refused", "登记传输文件夹" in js_err(A, f"await {T}.exportFiles({{scope:'all'}})"), True)
check("Zotero data directory refused as transfer folder", "数据目录" in js_err(A, f"await {T}.setFolderFromPicker(Zotero.DataDirectory.dir)"))
check("a folder inside the data directory refused", "数据目录" in js_err(A, f"await {T}.setFolderFromPicker(PathUtils.join(Zotero.DataDirectory.dir,'storage'))"))
check("a file refused as transfer folder", "打不开" in js_err(A, f"await {T}.setFolderFromPicker(PathUtils.join(Zotero.DataDirectory.dir,'zotero.sqlite'))"))
for p in (A, B): ev(p, f"await {T}.setFolderFromPicker(args)", CLOUD)

print("1. two libraries with the same attachment keys")
K = dict(plain="AAAA2222", cache="AAAA3333", diff="AAAA4444", same="AAAA5555", stranger="AAAA6666", norec="AAAA7777", toup="AAAA8888", wrongA="AAAA9999", hiddenA="BBBB2222", annot="BBBB3333",
         race="BBBB4444", holder="BBBB5555", wrongB="BBBB6666", appears="BBBB7777", hashok="BBBB8888", hashbad="BBBB9999", cjk="CCCC2222", reverse="CCCC3333", todl="DDDD8888", todlbad="DDDD9999", todlok="EEEE2222")
NAME = {k: "paper.pdf" for k in K}; NAME["cjk"] = "王 等 - 2020 - 晶圆键合 (final).pdf"
C = {k: pdf(k) for k in K}
for n, k in K.items():
    o = dict(key=k, parent=pkey(k), filename=NAME[n])
    if n == "wrongA": o["tags"] = ["agent:wrong-file"]
    if n == "hiddenA": o["parentTags"] = ["No-Agent"]
    if n == "reverse": att(A, **o, syncState="in_sync")
    else: att(A, **o, content=C[n])
for n, k in K.items():
    if n == "norec": continue
    o = dict(key=k, parent=pkey(k), filename=NAME[n], syncState="in_sync")
    if n == "cache": o["extra"] = {".zotero-ft-cache": "full text from sync"}
    if n == "diff": o["content"] = pdf("another version")
    if n in ("same", "reverse"): o["content"] = C[n]
    if n == "stranger": o["extra"] = {"other.pdf": "%PDF-1.4 somebody else's"}
    if n == "toup": o["syncState"] = "to_upload"
    if n == "hiddenA": o["parentTags"] = ["no-agent"]
    if n == "annot": o["annotation"] = True
    if n == "wrongB": o["tags"] = ["agent:wrong-file"]
    if n == "hashok": o["hash"] = md5(C[n])
    if n == "hashbad": o["hash"] = "f" * 32
    if n.startswith("todl"): o["syncState"] = "to_download"   # the server's item data names a file that never arrived (what Windows shows for the Mac's files)
    if n == "todlbad": o["cacheMd5"] = "e" * 32
    if n == "todlok": o["cacheMd5"] = md5(C[n])
    if "content" in o: att(B, **o)
    else: ev(B, "return Zotero.__t.att(args)", o)
itemsA, itemsB = ev(A, "return Zotero.__t.items()"), ev(B, "return Zotero.__t.items()")

print("2. A exports through MCP (bridge)")
eq("bridge 0.9.6 lists this plugin by default: nothing was set by hand", ev(A, "const { AddonManager } = ChromeUtils.importESModule('resource://gre/modules/AddonManager.sys.mjs'); return [(await AddonManager.getAddonByID('claude-bridge@zotero-claude-bridge')).version, Services.prefs.prefHasUserValue('extensions.zotero-claude-bridge.extensions'), Zotero.FileTransfer.bridge().connected]").__getitem__(slice(1, 3)), [False, True])
tools = {t["name"]: t for t in mcp(A, "tools/list")}
names = sorted(n for n in tools if n.startswith("transfer_"))
eq("the bridge offers exactly four transfer tools", names, ["transfer_export", "transfer_import_apply", "transfer_import_plan", "transfer_status"])
eq("read-only hints", [tools[n]["annotations"]["readOnlyHint"] for n in names], [False, False, True, True])
eq("no tool is marked destructive", [tools[n]["annotations"]["destructiveHint"] for n in names], [False] * 4)
check("no tool takes a folder or path", not any(("folder" in p or "path" in p) for n in names for p in tools[n]["inputSchema"]["properties"]))
eq("unknown argument refused", "Unknown argument" in mcp(A, "transfer_export", {"folder": "/tmp/x"}).get("error", ""), True)
st = mcp(A, "transfer_status")
eq("status on A (wrong-file and no-agent not counted)", [st["local"][x] for x in ("stored_pdf", "with_file", "without_file", "waiting_for_upload")], [19, 18, 1, 18])
dry = mcp(A, "transfer_export", {"scope": "all", "dry_run": True})
eq("dry run", [dry.get("would_export"), dry.get("skipped")], [18, {"excluded_agent:wrong-file": 1, "excluded_no-agent": 1, "no_local_file": 1}])
check("dry run wrote nothing", os.listdir(CLOUD) == [])
ex = mcp(A, "transfer_export", {"scope": "all"})
eq("exported 18", [ex.get("exported"), ex.get("failed_count")], [18, 0])
devA = ex["device"]; batch1 = f"{CLOUD}/{devA}/{ex['batch']}"
eq("batch layout", sorted(os.listdir(batch1)), ["COMPLETE", "files", "manifest.jsonl"])
eq("files are named by attachment key", sorted(os.listdir(batch1 + "/files")), sorted(k + ".pdf" for n, k in K.items() if n not in ("wrongA", "hiddenA", "reverse")))
man = open(batch1 + "/manifest.jsonl", "rb").read()
eq("COMPLETE names the manifest's SHA-256", json.loads(open(batch1 + "/COMPLETE").read())["manifestSha256"], sha(man))
lines = [json.loads(l) for l in man.decode().splitlines()]
eq("manifest fields", sorted(lines[0]), sorted(["akey", "parentKey", "library", "filename", "size", "sha256", "md5", "mtimeMs", "contentType"]))
check("manifest has no titles and no local paths", b"Secret" not in man and b"/private" not in man and b"storage" not in man)
e1 = next(l for l in lines if l["akey"] == K["cjk"])
eq("manifest entry matches the file", [e1["sha256"], e1["md5"], e1["size"], e1["library"], e1["parentKey"], e1["filename"]], [sha(C["cjk"]), md5(C["cjk"]), len(C["cjk"]), f"u{UID}", pkey(K["cjk"]), NAME["cjk"]])
eq("exported file is byte-identical", open(f"{batch1}/files/{K['cjk']}.pdf", "rb").read(), C["cjk"])
eq("second export has nothing new", mcp(A, "transfer_export", {"scope": "all"}).get("exported"), 0)
eq("scope keys by parent key, again", mcp(A, "transfer_export", {"scope": "keys", "keys": [pkey(K["plain"])], "again": True, "dry_run": True}).get("would_export"), 1)
eq("exclude_keys", mcp(A, "transfer_export", {"scope": "keys", "keys": [K["plain"]], "exclude_keys": [K["plain"]], "again": True, "dry_run": True}).get("skipped"), {"excluded_listed": 1})
man2 = ev(A, f"return {T}.exportFiles({{scope:'all'}})")
eq("by hand, no-agent is the user's own business: one more file", [man2["exported"], man2["skipped"].get("already_exported")], [1, 18])
eq("A's library is untouched by exporting", [ev(A, "return Zotero.__t.items()")], [itemsA])

print("3. B plans through MCP")
os.rename(f"{batch1}/files/{K['holder']}.pdf", f"{batch1}/files/{K['holder']}.hold")   # the cloud drive has not delivered this one yet
filesB, recsB = ev(B, "return Zotero.__t.allFiles()"), ev(B, "return Zotero.__t.allRecs()")
stB = mcp(B, "transfer_status")
# two batches made within the same second are ordered by their random suffix, so compare without order
eq("B sees A's two batches", sorted((b["state"], b["files"], b["from_this_computer"]) for b in stB["batches"]), [["complete", 1, False], ["complete", 18, False]])
plan = mcp(B, "transfer_import_plan", {"limit": 200})
eq("plan counts", plan.get("counts"), {"ready": 9, "same": 1, "different": 1, "no_record": 1, "waiting": 1, "excluded": 2, "skipped": 4})
eq("plan reasons", plan.get("reasons"), {"folder_has_other_files": 1, "sync_state_to_upload": 1, "synced_hash_differs": 1, "server_expects_another_file": 1, "agent:wrong-file": 1, "no-agent": 1})
state = {r["akey"]: r["state"] for r in plan["rows"]}
eq("ready keys", sorted(k for k, s in state.items() if s == "ready"), sorted(K[n] for n in ("plain", "cache", "annot", "race", "appears", "hashok", "cjk", "todl", "todlok")))
eq("planning wrote nothing into storage", ev(B, "return Zotero.__t.allFiles()"), filesB)
pid = plan["plan_id"]
eq("plan rows by state", [r["akey"] for r in mcp(B, "transfer_import_plan", {"plan_id": pid, "state": "waiting"})["rows"]], [K["holder"]])

print("4. B applies: the user must allow it; two files turn up at the target in the meantime")
intruder = pdf("a file that arrived after the plan")
ev(B, "await IOUtils.makeDirectory(PathUtils.join(Zotero.DataDirectory.dir,'storage',args[0]),{ignoreExisting:true}); await IOUtils.write(PathUtils.join(Zotero.DataDirectory.dir,'storage',args[0],'paper.pdf'), new Uint8Array(args[1]))", [K["appears"], list(intruder)])
racer = pdf("written between the last check and the rename")
ev(B, f"{T}._test = {{ beforeCommit: async (o) => {{ if (o.akey === args[0]) await IOUtils.write(o.target, new Uint8Array(args[1])); }} }}", [K["race"], list(racer)])
r = mcp(B, "transfer_import_apply", {"plan_id": pid})
eq("first call waits for the user", r.get("state"), "waiting_for_user")
eq("second call still waits, nothing placed", [mcp(B, "transfer_import_apply", {"plan_id": pid}).get("state"), ev(B, "return Zotero.__t.file(args,'paper.pdf')", K["plain"])], ["waiting_for_user", None])
check("the window is open and shows the question", ev(B, f"const w = {T}.window(); await Zotero.Promise.delay(1500); return !!w && !w.document.getElementById('ask').hidden && /9 个文件/.test(w.document.getElementById('askText').textContent)"))
ev(B, "Zotero.FileTransferAgent.allow(args)", pid)   # what the 允许 button does
for _ in range(60):
    r = mcp(B, "transfer_import_apply", {"plan_id": pid, "limit": 200})
    if r.get("state") == "done": break
    time.sleep(0.5)
ev(B, f"{T}._test = null")
eq("result", [r.get("state"), r.get("placed"), r.get("of"), r.get("results"), r.get("reasons")], ["done", 7, 9, {"placed": 7, "skipped": 2}, {"different": 1, "target_appeared": 1}])
for n in ("plain", "cache", "annot", "hashok", "cjk", "todl", "todlok"):
    f = ev(B, "return Zotero.__t.file(args[0],args[1])", [K[n], NAME[n]]); m = next(l for l in lines if l["akey"] == K[n])
    eq(f"{n}: placed, identical, mtime restored", [f and f["sha"], f and f["size"], f and f["mtime"]], [md5(C[n]), len(C[n]), m["mtimeMs"]])
eq("race: the other file stays, ours is not placed", ev(B, "return Zotero.__t.file(args,'paper.pdf')", K["race"])["sha"], md5(racer))
eq("appeared after the plan: left alone", ev(B, "return Zotero.__t.file(args,'paper.pdf')", K["appears"])["sha"], md5(intruder))
after = ev(B, "return Zotero.__t.allFiles()")
eq("every file that was in B's storage before is unchanged", {k: v for k, v in after.items() if k in filesB}, filesB)
eq("exactly the expected new files", sorted(k for k in after if k not in filesB), sorted([f"{K[n]}/{NAME[n]}" for n in ("plain", "cache", "annot", "hashok", "cjk", "race", "appears", "todl", "todlok")]))
eq("syncState, storageHash, storageModTime untouched", ev(B, "return Zotero.__t.allRecs()"), recsB)
rec = ev(B, "return Zotero.__t.rec(args)", K["annot"])
eq("Zotero now sees the file; the annotation is still on the attachment", [rec["cached"], rec["annotations"]], [True, 1])
eq("no item added, changed to trash or removed", ev(B, "return Zotero.__t.items()"), itemsB)
j = [json.loads(l) for l in open(f"{R}/B{RUN}/data/file-transfer/journal/{pid}.jsonl")]
eq("journal: prepared before committed before verified", [x["state"] for x in j if x.get("akey") == K["plain"]], ["prepared", "committed", "verified"])
eq("journal: the race is recorded as not placed", [x["state"] for x in j if x.get("akey") == K["race"]], ["prepared", "not_placed"])
r2 = mcp(B, "transfer_import_apply", {"plan_id": pid})
eq("applying the same plan again repeats nothing", [r2.get("state"), r2.get("placed"), ev(B, "return Zotero.__t.allFiles()") == after, len(open(f"{R}/B{RUN}/data/file-transfer/journal/{pid}.jsonl").readlines())], ["done", 7, True, len(j)])
plan2 = mcp(B, "transfer_import_plan", {})
eq("a new plan finds them already there", [plan2["counts"].get("ready"), plan2["counts"].get("same"), plan2["counts"].get("different")], [None, 8, 3])
eq("nothing to do", mcp(B, "transfer_import_apply", {"plan_id": plan2["plan_id"]}).get("state"), "nothing_to_do")

eq("the no-overwrite self-check ran before the first import and passed", [ev(B, f"return (await {T}.selfTest()).ok"), mcp(B, "transfer_status")["no_overwrite_check"]], [True, "passed"])

print("5. the held-back file arrives; the user has ticked 'do not ask again'")
os.rename(f"{batch1}/files/{K['holder']}.hold", f"{batch1}/files/{K['holder']}.pdf")
ev(B, "Zotero.FileTransferAgent.setAuto(true)")   # what the checkbox does
plan3 = mcp(B, "transfer_import_plan", {})
r = mcp(B, "transfer_import_apply", {"plan_id": plan3["plan_id"]})
eq("placed without asking", [plan3["counts"].get("ready"), r.get("state"), r.get("placed"), ev(B, "return Zotero.__t.file(args,'paper.pdf')", K["holder"])["sha"]], [1, "done", 1, md5(C["holder"])])
ev(B, "Zotero.FileTransferAgent.setAuto(false)")
eq("a plan made in the window cannot be applied by an agent", "made in the Zotero window" in mcp(B, "transfer_import_apply", {"plan_id": ev(B, f"return (await {T}.plan({{}})).plan_id")}).get("error", ""), True)

print("6. the other direction, by hand: B exports, A imports")
exB = ev(B, f"return {T}.exportFiles({{scope:'all'}})")
check("B exported what it has", exB["exported"] >= 9 and exB["failed_count"] == 0, json.dumps(exB))
filesA = ev(A, "return Zotero.__t.allFiles()")
planA = ev(A, f"return {T}.plan({{}})")
eq("A: one file to place, B's other version is reported, not taken", [planA["counts"].get("ready"), planA["reasons"].get("batches_disagree")], [1, 3])
rA = ev(A, f"return {T}.apply(args)", planA["plan_id"])
afterA = ev(A, "return Zotero.__t.allFiles()")
eq("A got its missing file and nothing else changed", [rA["placed"], sorted(k for k in afterA if k not in filesA), {k: v for k, v in afterA.items() if k in filesA} == filesA, ev(A, "return Zotero.__t.file(args,'paper.pdf')", K["reverse"])["sha"]],
   [1, [K["reverse"] + "/paper.pdf"], True, md5(C["reverse"])])
eq("B: same key with different content in two batches is not chosen", {r["akey"]: r.get("reason") for r in mcp(B, "transfer_import_plan", {"limit": 200})["rows"] if r["state"] == "skipped" and r.get("reason") == "batches_disagree"}.keys() >= {K["diff"]}, True)

print("7. batches that are incomplete, tampered with, or not ours")
def fake(device, name, entries, complete=True, manifest=True, bad_sha=False, extra_lines=()):
    d = f"{CLOUD}/{device}/{name}"; os.makedirs(d + "/files")
    out = []
    for e in entries:
        body = e.pop("body"); link = e.pop("link", None); real = e.pop("real", body)
        p = f"{d}/files/{e['akey']}.pdf"
        if link: open(link, "wb").write(real); os.symlink(link, p)
        elif real is not None: open(p, "wb").write(real)
        out.append(json.dumps({"akey": e["akey"], "parentKey": pkey(e["akey"]), "library": e.get("library", f"u{UID}"), "filename": "paper.pdf", "size": len(body), "sha256": sha(body), "md5": md5(body), "mtimeMs": 1600000000000, "contentType": "application/pdf"}))
    text = ("\n".join(out + list(extra_lines)) + "\n").encode()
    if manifest: open(d + "/manifest.jsonl", "wb").write(text)
    if complete: open(d + "/COMPLETE", "w").write(json.dumps({"format": 1, "manifestSha256": "0" * 64 if bad_sha else sha(text), "files": len(out), "bytes": 0, "created": "x"}))
    return f"{device}/{name}"
F = dict(other="CCCC4444", link="CCCC5555", corrupt="CCCC6666", first="CCCC7777", second="CCCC8888", partial="CCCC9999", late="DDDD2222", forged="DDDD3333")
for k in F.values(): ev(B, "return Zotero.__t.att(args)", dict(key=k, parent=pkey(k), filename="paper.pdf", syncState="in_sync"))
b_partial = fake("aaaa0001", "20270101T000000Z-0001", [dict(akey=F["partial"], body=pdf("p"))], complete=False)
b_late = fake("aaaa0001", "20270101T000001Z-0002", [dict(akey=F["late"], body=pdf("l"))], manifest=False)
b_forged = fake("aaaa0001", "20270101T000002Z-0003", [dict(akey=F["forged"], body=pdf("f"))], bad_sha=True)
b_mixed = fake("aaaa0001", "20270101T000003Z-0004", [dict(akey=F["other"], body=pdf("o"), library="u999"), dict(akey=F["link"], body=pdf("k"), link=R + "/elsewhere.pdf"),
    dict(akey=F["corrupt"], body=pdf("good"), real=pdf("evil"))], extra_lines=['{"akey":"../../../etc","parentKey":null,"library":"u4242","filename":"x.pdf","size":5,"sha256":"' + "a" * 64 + '","md5":"' + "b" * 32 + '","mtimeMs":5,"contentType":"application/pdf"}',
    json.dumps({"akey": "DDDD4444", "parentKey": None, "library": f"u{UID}", "filename": "../../zotero.sqlite", "size": 5, "sha256": "a" * 64, "md5": "b" * 32, "mtimeMs": 5, "contentType": "application/pdf"})])
os.makedirs(f"{CLOUD}/not-a-device/20270101T000000Z-0001/files"); os.makedirs(f"{CLOUD}/aaaa0001/..evil", exist_ok=True)
stB = mcp(B, "transfer_status")
bs = {b["batch"]: b["state"] for b in stB["batches"]}
eq("batch states", [bs.get(b_partial), bs.get(b_late), bs.get(b_forged), bs.get(b_mixed)], ["incomplete", "waiting", "bad", "complete"])
check("folders with other names are not read", not any("not-a-device" in b or "evil" in b for b in bs))
filesB = ev(B, "return Zotero.__t.allFiles()")
plan4 = mcp(B, "transfer_import_plan", {"limit": 200})
s4 = {r["akey"]: (r["state"], r.get("reason")) for r in plan4["rows"]}
eq("other account / symlink / incomplete / late / forged", [s4.get(F["other"]), s4.get(F["link"]), s4.get(F["partial"]), s4.get(F["late"]), s4.get(F["forged"])], [["skipped", "other_library"], ["waiting", None], None, None, None])
check("forged manifest lines never become rows", "DDDD4444" not in s4 and not any("etc" in k for k in s4))
eq("a file with the right size and wrong content looks ready until it is checked", s4.get(F["corrupt"]), ["ready", None])
ev(B, "Zotero.FileTransferAgent.setAuto(true)")
r4 = mcp(B, "transfer_import_apply", {"plan_id": plan4["plan_id"], "limit": 200})
eq("the wrong content is refused after the staging copy", [r4.get("placed"), r4.get("reasons")], [0, {"checksum_differs": 1}])
eq("storage unchanged", ev(B, "return Zotero.__t.allFiles()"), filesB)
# nothing is deleted: the copies that were not placed (the race, the file that appeared, the wrong content) stay in staging
eq("copies that were not placed are kept in staging and reported", mcp(B, "transfer_status")["staging_leftovers"], 3)

print("8. stopped halfway, then finished by a new plan")
b_two = fake("aaaa0001", "20270102T000000Z-0005", [dict(akey=F["first"], body=pdf("1")), dict(akey=F["second"], body=pdf("2"))])
plan5 = mcp(B, "transfer_import_plan", {"batches": [b_two]})
ev(B, f"{T}._test = {{ beforeCommit: async () => {T}.cancel() }}")
r5 = mcp(B, "transfer_import_apply", {"plan_id": plan5["plan_id"]}); ev(B, f"{T}._test = null")
eq("stopped after the first file", [plan5["counts"], r5.get("placed"), r5.get("results"), r5.get("stopped_because")], [{"ready": 2}, 1, {"placed": 1, "not_done": 1}, "cancelled"])
plan6 = mcp(B, "transfer_import_plan", {"batches": [b_two]}); r6 = mcp(B, "transfer_import_apply", {"plan_id": plan6["plan_id"]})
eq("the new plan places only the rest", [plan6["counts"], r6.get("placed")], [{"same": 1, "ready": 1}, 1])
open(f"{R}/B{RUN}/data/file-transfer/journal/plan_00000000aa.jsonl", "w").write(json.dumps({"plan": "plan_00000000aa", "time": "2026-01-01T00:00:00Z"}) + "\n" + json.dumps({"akey": "DDDD5555", "state": "prepared", "target": "/x"}) + "\n")
stB = mcp(B, "transfer_status")
eq("a journal that stops at 'prepared' is reported, not resumed", [[(i["plan"], i["files"]) for i in stB["interrupted"]], "interrupted_note" in stB], [[["plan_00000000aa", [{"akey": "DDDD5555", "state": "prepared"}]]], True])
ev(B, "Zotero.FileTransferAgent.setAuto(false)")

print("9. withdraw (window only)")
last = ev(B, f"return {T}.lastWithdrawable()")
eq("the latest import is offered", [last["plan"], last["files"]], [plan6["plan_id"], 1])
w = ev(B, f"return {T}.withdraw(args)", last["plan"])
moved = f"{R}/B{RUN}/data/file-transfer/withdrawn/{last['plan']}/{F['second']}/paper.pdf"
eq("moved into the kept folder, byte-identical; Zotero sees no file again", [w["withdrawn"], os.path.exists(moved) and open(moved, "rb").read() == pdf("2"), ev(B, "return Zotero.__t.file(args,'paper.pdf')", F["second"]), ev(B, "return Zotero.__t.rec(args)", F["second"])["cached"]], [1, True, None, False])
eq("withdrawing again does nothing", ev(B, f"return {T}.withdraw(args)", last["plan"])["of"], 0)
# the first import: one file was edited since, one was synced by Zotero since, three are still ours
ev(B, "await IOUtils.write(PathUtils.join(Zotero.DataDirectory.dir,'storage',args[0],'paper.pdf'), new Uint8Array(args[1]))", [K["plain"], list(pdf("edited by the user"))])
ev(B, "const a = Zotero.Items.getByLibraryAndKey(Zotero.Libraries.userLibraryID, args[0]); a.attachmentSyncedHash = args[1]; a.attachmentSyncedModificationTime = 1700000000000; await a.saveTx({skipAll:true})", [K["cache"], md5(C["cache"])])
w = ev(B, f"return {T}.withdraw(args)", pid)
by = {d["akey"]: (d["result"], d.get("reason")) for d in w["details"]}
eq("only files that are provably still ours are moved", [by[K["plain"]][0], by[K["cache"]], by[K["annot"]][0], by[K["hashok"]][0], by[K["cjk"]][0]], ["kept", ["kept", "zotero_synced_it_since"], "withdrawn", "withdrawn", "withdrawn"])
check("the edited file was kept because it changed", by[K["plain"]][1] in ("mtime_changed", "size_changed", "content_changed"))
eq("kept files are still in place; the cache file of a withdrawn one too", [ev(B, "return Zotero.__t.file(args,'paper.pdf')", K["plain"])["sha"], ev(B, "return Zotero.__t.file(args,'paper.pdf')", K["cache"])["sha"], ev(B, "return Zotero.__t.rec(args)", K["annot"])["annotations"]], [md5(pdf("edited by the user")), md5(C["cache"]), 1])
check("the withdrawn file with a Chinese name is kept under its key", os.path.exists(f"{R}/B{RUN}/data/file-transfer/withdrawn/{pid}/{K['cjk']}/{NAME['cjk']}"))
eq("items untouched by all of this", ev(B, "return Zotero.__t.items()").split("/")[1], "0")

print("10. the bridge's read-only switch, and the window")
ev(B, "Zotero.Prefs.set('extensions.zotero-claude-bridge.readOnly', true, true)")
eq("read-only: export refused, status allowed", ["read-only" in mcp(B, "transfer_export", {"dry_run": True}).get("error", ""), "read-only" in mcp(B, "transfer_import_apply", {"plan_id": "x"}).get("error", ""), "local" in mcp(B, "transfer_status")], [True, True, True])
ev(B, "Zotero.Prefs.set('extensions.zotero-claude-bridge.readOnly', false, true)")
ev(B, "Zotero.Prefs.set('extensions.zotero-claude-bridge.extensions', '', true)")
eq("not on the bridge's list: no transfer tools, the window still works", [[t["name"] for t in mcp(B, "tools/list") if t["name"].startswith("transfer_")], ev(B, f"return {T}.bridge().connected"), "local" in ev(B, f"return {T}.status()")], [[], False, True])
ev(B, "Zotero.Prefs.clear('extensions.zotero-claude-bridge.extensions', true)")
ui = ev(B, f"{T}.openWindow(); await Zotero.Promise.delay(2500); const d = {T}.window().document; return {{ folder: d.getElementById('folder').textContent, local: d.getElementById('local').textContent, ai: d.getElementById('ai').textContent, last: d.getElementById('last').textContent, menu: !!Zotero.getMainWindow().document.getElementById('file-transfer-menu') }}")
check("window shows folder, inventory, AI entry; the Tools menu has the item", ui["folder"] == CLOUD and "存储型 PDF 附件" in ui["local"] and "已接通" in ui["ai"] and ui["menu"], json.dumps(ui, ensure_ascii=False))
ui2 = ev(B, f"const w = {T}.window(), d = w.document; d.getElementById('plan').click(); await Zotero.Promise.delay(3000); return {{ msg: d.getElementById('planMsg').textContent, list: d.getElementById('planList').textContent, apply: d.getElementById('apply').textContent }}")
check("window: preview button fills the list", "批次" in ui2["msg"] and len(ui2["list"]) > 5, json.dumps(ui2, ensure_ascii=False))
ev(B, f"{T}.window().close()")
eq("one job at a time", "另一个任务" in js_err(B, f"const p = {T}.plan({{}}); try {{ await {T}.exportFiles({{scope:'all', dry_run:true}}); }} finally {{ await p; }}"), True)

print("11. large files are hashed in pieces")
big = {"DDDD6666": b"%PDF-1.4\n" + os.urandom(4 * 1024 * 1024 - 9), "DDDD7777": b"%PDF-1.4\n" + os.urandom(9 * 1024 * 1024 + 1)}   # exactly one chunk; two chunks and a bit
for k, body in big.items():
    open(f"{R}/big.bin", "wb").write(body)
    ev(A, "await Zotero.__t.att({key: args[0], parent: 'Z' + args[0].slice(1), filename: 'big.pdf'}); const d = PathUtils.join(Zotero.DataDirectory.dir,'storage',args[0]); await IOUtils.makeDirectory(d,{ignoreExisting:true}); await IOUtils.copy(args[1], PathUtils.join(d,'big.pdf'))", [k, f"{R}/big.bin"])
    ev(B, "return Zotero.__t.att(args)", dict(key=k, parent=pkey(k), filename="big.pdf", syncState="in_sync"))
exL = ev(A, f"return {T}.exportFiles({{scope:'keys', keys: args}})", list(big))
mL = {json.loads(l)["akey"]: json.loads(l) for l in open(f"{CLOUD}/{exL['device']}/{exL['batch']}/manifest.jsonl")}
eq("checksums of 4 MiB and 9 MiB files", [[mL[k]["sha256"], mL[k]["md5"], mL[k]["size"]] for k in big], [[sha(b), md5(b), len(b)] for b in big.values()])
pL = ev(B, f"return {T}.plan({{batches: [args]}})", f"{exL['device']}/{exL['batch']}"); rL = ev(B, f"return {T}.apply(args)", pL["plan_id"])
eq("placed and identical", [rL["placed"]] + [ev(B, "return Zotero.__t.file(args,'big.pdf')", k)["sha"] for k in big], [2] + [md5(b) for b in big.values()])

print("12. automatic import: off by default; new batches, late files and late records")
N = ["EEEE3333", "EEEE4444", "EEEE5555", "EEEE6666", "EEEE7777", "EEEE8888"]
for k in (N[0], N[1], N[3], N[4], N[5]): ev(B, "return Zotero.__t.att(args)", dict(key=k, parent=pkey(k), filename="paper.pdf", syncState="to_download" if k == N[1] else "in_sync"))
b_auto = fake("bbbb0002", "20270201T000000Z-0001", [dict(akey=k, body=pdf("auto " + k)) for k in N[:4]])
held = f"{CLOUD}/{b_auto}/files/{N[3]}"; os.rename(held + ".pdf", held + ".hold")      # N[3]: the cloud drive is late; N[2]: no record on B yet
got = lambda k: ev(B, "return Zotero.__t.file(args,'paper.pdf')", k)
auto = lambda why="test": ev(B, f"return {T}.autoCheck(args)", why)
state = lambda: json.load(open(f"{R}/B{RUN}/data/file-transfer/auto.json"))
eq("off by default: nothing happens", [ev(B, f"return {T}.autoEnabled()"), auto(), got(N[0]), mcp(B, "transfer_status")["auto_import"]["enabled"]], [False, {"ran": False}, None, False])
before = ev(B, "return Zotero.__t.allFiles()")
ev(B, f"Zotero.Prefs.set('extensions.file-transfer.auto.watch', true, true)")           # the pref the checkbox sets; the timers are not needed here
r = auto("first")
check("first run: the two files that can be placed are placed", r.get("ran") and r["placed"] >= 2 and got(N[0])["sha"] == md5(pdf("auto " + N[0])) and got(N[1])["sha"] == md5(pdf("auto " + N[1])), json.dumps(r))
eq("the late file and the missing record stay open, nothing is placed for them", [got(N[2]), got(N[3]), {N[2], N[3]} <= set(state()["open"]), b_auto in state()["seen"]], [None, None, True, True])
mid = ev(B, "return Zotero.__t.allFiles()")
eq("files that were there before are unchanged", {k: v for k, v in mid.items() if k in before}, before)
r = auto("again")
eq("second run finds nothing new to place", [r.get("placed"), ev(B, "return Zotero.__t.allFiles()") == mid], [0, True])
os.rename(held + ".hold", held + ".pdf"); ev(B, "return Zotero.__t.att(args)", dict(key=N[2], parent=pkey(N[2]), filename="paper.pdf", syncState="in_sync"))
r = auto("after_sync")
eq("the file arrived and the record was synced: both are placed now", [r.get("placed"), got(N[2])["sha"], got(N[3])["sha"], {N[2], N[3]} & set(state()["open"])], [2, md5(pdf("auto " + N[2])), md5(pdf("auto " + N[3])), set()])
b5 = fake("bbbb0002", "20270201T000100Z-0002", [dict(akey=N[4], body=pdf("auto " + N[4]))])
ev(B, f"{T}.setAutoWatch(true); await Zotero.Promise.delay(4000)")                      # what the checkbox does: starts the timers and looks once
eq("ticking the box looks at once", got(N[4]) and got(N[4])["sha"], md5(pdf("auto " + N[4])))
ev(B, "return Zotero.__t.att(args)", dict(key="FFFF2222", parent=pkey("FFFF2222"), filename="paper.pdf", syncState="in_sync"))
fake("bbbb0002", "20270201T000200Z-0003", [dict(akey="FFFF2222", body=pdf("auto sync"))])
ev(B, "await Zotero.Notifier.trigger('finish', 'sync', []); await Zotero.Promise.delay(4000)")
eq("a finished Zotero sync makes it look", got("FFFF2222") and got("FFFF2222")["sha"], md5(pdf("auto sync")))
info = mcp(B, "transfer_status")["auto_import"]
check("status and log", info["enabled"] and info["last"]["placed"] >= 1 and os.path.exists(f"{R}/B{RUN}/data/file-transfer/auto-log.jsonl"), json.dumps(info))
ev(B, f"{T}.setAutoWatch(false)")
fake("bbbb0002", "20270201T000300Z-0004", [dict(akey=N[5], body=pdf("auto " + N[5]))])
ev(B, "await Zotero.Notifier.trigger('finish', 'sync', []); await Zotero.Promise.delay(2500)")
eq("switched off again: nothing more is placed", [auto(), got(N[5])], [{"ran": False}, None])
eq("still no item removed or trashed", ev(B, "return Zotero.__t.items()").split("/")[1], "0")

print(f"\n{passed} passed, {failed} failed")
sys.exit(1 if failed else 0)
