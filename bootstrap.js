/* global Zotero, Services, Components */
var chromeHandle;
async function startup({ id, version, rootURI }) {
  await Zotero.initializationPromise;
  const aom = Components.classes["@mozilla.org/addons/addon-manager-startup;1"].getService(Components.interfaces.amIAddonManagerStartup);
  chromeHandle = aom.registerChrome(Services.io.newURI(rootURI + "manifest.json"), [["content", "file-transfer", "content/"]]);
  const scope = {};
  // ignoreCache: otherwise an upgraded plugin keeps running the previous version's cached script
  Services.scriptloader.loadSubScriptWithOptions(rootURI + "src/core.js", { target: scope, ignoreCache: true });
  Zotero.FileTransferCore = scope.FileTransferCore;
  Services.scriptloader.loadSubScriptWithOptions(rootURI + "src/transfer.js", { ignoreCache: true });
  Zotero.FileTransfer.init({ id, version, rootURI });
  Services.scriptloader.loadSubScriptWithOptions(rootURI + "src/agent.js", { ignoreCache: true });
  Zotero.FileTransferAgent.init(version);
  for (const w of Zotero.getMainWindows()) Zotero.FileTransfer.addMenu(w);
}
function onMainWindowLoad({ window }) { Zotero.FileTransfer?.addMenu(window); }
function onMainWindowUnload({ window }) { Zotero.FileTransfer?.removeMenu(window); }
function shutdown() {
  for (const w of Zotero.getMainWindows()) Zotero.FileTransfer?.removeMenu(w);
  Zotero.FileTransferAgent?.shutdown(); delete Zotero.FileTransferAgent;
  Zotero.FileTransfer?.shutdown();
  delete Zotero.FileTransfer; delete Zotero.FileTransferCore;
  chromeHandle?.destruct(); chromeHandle = null;
}
function install() {}
function uninstall() {}
