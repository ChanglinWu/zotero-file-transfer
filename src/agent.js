/* global Zotero */
/*
 * The four tools for agents, offered through Zotero.ClaudeBridgeExtensions (the bridge plugin reads
 * that Map at every call; it uses them only if this plugin's ID is in its pref
 * extensions.zotero-claude-bridge.extensions).
 * There is no tool here that withdraws, cleans up, deletes, or changes a setting.
 * Every call runs with agent: true, so items tagged no-agent or agent:wrong-file are left out.
 */
Zotero.FileTransferAgent = new function () {
  const L = Zotero.FileTransfer, C = Zotero.FileTransferCore;
  const ID = L.ID, AUTO = "extensions.file-transfer.auto.import", ASK_MS = 60 * 60 * 1000;
  const asks = new Map(); // plan id -> { state: "waiting_for_user" | "allowed" | "denied", plan }
  const fail = (m) => { throw new Error(m); };
  this.auto = () => !!Zotero.Prefs.get(AUTO, true);
  this.setAuto = (v) => Zotero.Prefs.set(AUTO, !!v, true); // the window's checkbox only
  this.waiting = () => [...asks.values()].find((a) => a.state === "waiting_for_user") || null;
  // The window's buttons
  this.allow = function (planID) {
    const a = asks.get(planID); if (!a || a.state !== "waiting_for_user") return;
    a.state = "allowed";
    L.apply(planID).catch((e) => { a.error = String(e.message || e); Zotero.logError(e); });
  };
  this.deny = function (planID) { const a = asks.get(planID); if (a && a.state === "waiting_for_user") a.state = "denied"; };

  const S = (props, required = []) => ({ type: "object", properties: props, required, additionalProperties: false });
  const KEYS = (d) => ({ type: "array", items: { type: "string" }, maxItems: 5000, description: d });
  const PAGE = { limit: { type: "integer", description: "Detail rows to return, default 50, at most 200" }, offset: { type: "integer" } };
  const READ = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
  const details = (rows, a) => C.page(a.state ? rows.filter((r) => (r.state || r.result) === a.state) : rows, a);

  this.tools = [
    { name: "transfer_status", title: "File transfer: status", annotations: READ, inputSchema: S({}),
      description: "File transfer between the user's computers through a cloud-drive folder. Shows whether the transfer folder is registered and reachable, how many stored PDF attachments of My Library " +
        "have a file here, lack one, or wait for upload, which batches each computer has exported, and anything left from an interrupted run. Start here. " +
        "Only the user can register the folder (Zotero: Tools → 文件搬运…). Items tagged no-agent or agent:wrong-file are not counted.",
      run: async () => L.status({ agent: true }) },
    { name: "transfer_export", title: "File transfer: export files to the transfer folder", write: true,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      inputSchema: S({ scope: { type: "string", enum: ["pending_upload", "all", "keys"], description: "pending_upload (default): files Zotero has not uploaded yet; all: every stored PDF with a file here; keys: the given keys" },
        keys: KEYS("Attachment keys or parent item keys, for scope keys"), exclude_keys: KEYS("Attachment keys to leave out"),
        dry_run: { type: "boolean", description: "Only count what would be exported" }, again: { type: "boolean", description: "Also export files this computer exported before and has not changed" } }),
      description: "Copy original PDF files from Zotero's storage into a new batch in the transfer folder (files named by attachment key, a manifest with checksums, a COMPLETE marker). " +
        "Writes only inside the transfer folder; the library is not changed and nothing is overwritten or removed. Trash, no-agent and agent:wrong-file are always left out. " +
        "The cloud-drive client then needs time to upload the batch.",
      run: async (a) => L.exportFiles({ ...a, agent: true }) },
    { name: "transfer_import_plan", title: "File transfer: plan putting files back", annotations: READ,
      inputSchema: S({ batches: { type: "array", items: { type: "string" }, maxItems: 500, description: "Only these batches, as device/batch from transfer_status; default: all complete batches" },
        exclude_keys: KEYS("Attachment keys to leave out"), plan_id: { type: "string", description: "Show an existing plan's rows instead of making a new plan" },
        state: { type: "string", description: "With plan_id: only rows in this state" }, ...PAGE }),
      description: "Read the batches in the transfer folder and decide, per attachment key, what could be put back here. Writes nothing. States: ready (record here, no file, and Zotero either found none on its server or still waits to download it: will be placed), " +
        "same (file here is identical), different (a different file is here: left alone), no_record (sync Zotero's data first), waiting (the cloud drive has not delivered the file yet: try later), " +
        "excluded, skipped (with a reason). Returns a plan_id valid for 60 minutes; pass it to transfer_import_apply, or back here with state to list rows.",
      run: async (a) => {
        if (a.plan_id) { const p = L.getPlan(a.plan_id) || fail("No such plan (plans are lost when Zotero restarts). Make a new one."); return { ...L.planView(p), ...details(p.rows, a) }; }
        const v = await L.plan({ batches: a.batches, exclude_keys: a.exclude_keys, agent: true });
        return { ...v, ...details(L.getPlan(v.plan_id).rows.filter((r) => r.state !== "same"), a) };
      } },
    { name: "transfer_import_apply", title: "File transfer: put files back", write: true,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: S({ plan_id: { type: "string" }, state: { type: "string", description: "Only result rows with this result (placed, waiting, skipped, failed, not_done)" }, ...PAGE }, ["plan_id"]),
      description: "Carry out a plan from transfer_import_plan: place each ready file into Zotero's local storage folder of the same attachment (same key). Only where no file is; nothing is ever overwritten, " +
        "removed or re-synced by this tool, and each file is checked against its checksum before and after. Unless the user has switched the question off, the user must first click 允许 in Zotero; " +
        "the call then returns state waiting_for_user: tell the user, and call again with the same plan_id to see running or done. Calling again never repeats the work.",
      run: async (a) => {
        const p = L.getPlan(a.plan_id) || fail("No such plan (plans are lost when Zotero restarts). Make a new one with transfer_import_plan.");
        if (!p.agent) fail("This plan was made in the Zotero window. Make your own with transfer_import_plan.");
        const done = () => ({ plan_id: p.id, state: "done", ...p.result.summary, ...details(p.result.results, a) });
        if (p.state === "done") return done();
        if (p.state === "running") return { plan_id: p.id, state: "running", progress: L.busy()?.progress || "" };
        if (!p.rows.some((r) => r.state === "ready")) return { plan_id: p.id, state: "nothing_to_do", counts: L.planView(p).counts };
        let ask = asks.get(p.id);
        if (this.auto() || ask?.state === "allowed") { if (ask?.error) fail(ask.error); await L.apply(p.id); return done(); }
        if (ask?.state === "denied") fail("The user declined this plan in Zotero.");
        if (Date.now() - p.created > ASK_MS) fail("This plan has expired. Make a new one with transfer_import_plan.");
        if (!ask) { ask = { state: "waiting_for_user", plan: p.id, view: L.planView(p) }; asks.set(p.id, ask); }
        L.openWindow(ask);
        return { plan_id: p.id, state: "waiting_for_user", hint: "Zotero now shows this plan in the 文件搬运 window. The user must click 允许 there. Tell the user, then call transfer_import_apply again with the same plan_id." };
      } },
  ];

  function check(schema, a) {
    if (!a || typeof a !== "object" || Array.isArray(a)) fail("Arguments must be an object");
    for (const k of Object.keys(a)) if (!schema.properties[k]) fail("Unknown argument: " + k);
    for (const k of schema.required || []) if (a[k] === undefined) fail("Missing argument: " + k);
    for (const [k, v] of Object.entries(a)) {
      const p = schema.properties[k], t = p.type;
      const ok = t === "array" ? Array.isArray(v) && v.length <= (p.maxItems || 500) && v.every((x) => typeof x === "string" && x.length <= 64) : t === "integer" ? Number.isInteger(v) : typeof v === t;
      if (!ok || (p.enum && !p.enum.includes(v))) fail("Bad argument: " + k);
    }
  }
  this.call = async (name, args = {}) => { const t = this.tools.find((x) => x.name === name) || fail("Unknown tool: " + name); check(t.inputSchema, args); return t.run(args); };

  // Make the Map only if nobody has; never replace another plugin's entry; take our own entry away on shutdown.
  this.init = (version) => {
    const map = (Zotero.ClaudeBridgeExtensions ||= new Map());
    map.set(ID, { name: "File Transfer", version, tools: this.tools.map((t) => ({ ...t, run: (a) => this.call(t.name, a) })) });
  };
  this.shutdown = () => { Zotero.ClaudeBridgeExtensions?.delete(ID); for (const a of asks.values()) if (a.state === "waiting_for_user") a.state = "denied"; };
};
