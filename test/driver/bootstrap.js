/* global Zotero */
// Test only. Runs JavaScript sent to http://127.0.0.1:<port>/ft-test/eval inside a test Zotero.
// It refuses to start unless the data directory is on the RAM disk.
const EP = "/ft-test/eval";
async function startup() {
  await Zotero.initializationPromise;
  if (!Zotero.DataDirectory.dir.startsWith("/private/tmp/pl-ram/")) { Zotero.logError("ft-test-driver: not a test data directory, not starting"); return; }
  const E = function () {};
  E.prototype = { supportedMethods: ["POST"], supportedDataTypes: ["application/json"], permitBookmarklet: false,
    init: async function (req) {
      try {
        const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
        const w = Zotero.getMainWindow();
        const r = await new AsyncFunction("Zotero", "IOUtils", "PathUtils", "window", "args", req.data.code)(Zotero, w.IOUtils, w.PathUtils, w, req.data.args);
        return [200, "application/json", JSON.stringify({ ok: true, result: r === undefined ? null : r })];
      } catch (e) { return [200, "application/json", JSON.stringify({ ok: false, error: String(e && e.message || e), stack: String(e && e.stack || "") })]; }
    } };
  Zotero.Server.Endpoints[EP] = E;
}
function shutdown() { delete Zotero.Server.Endpoints[EP]; }
function install() {} function uninstall() {}
