// The cloud-drive folder that batches are written to and read from. Set in the window (Tools → 文件搬运…) with a folder picker.
pref("extensions.file-transfer.folder", "");
// Random id of this computer, made at first start. It names this computer's folder inside the transfer folder.
pref("extensions.file-transfer.device", "");
// When an agent asks to put files back, ask the user in Zotero first. true: do not ask. Changed by the checkbox in the window.
pref("extensions.file-transfer.auto.import", false);
// Put files back by itself when another computer's batch arrives in the transfer folder. Changed by the checkbox in the window.
pref("extensions.file-transfer.auto.watch", false);
