#!/bin/bash
# Start or stop a test Zotero on the RAM disk: test/zotero.sh start A 23201 | stop A | port A
# Separate profile, empty data directory, own port, no sync login. Never the user's library.
set -euo pipefail
R=/private/tmp/pl-ram/zft; HERE="$(cd "$(dirname "$0")/.." && pwd)"
name=$2; P=$R/$name/profile; D=$R/$name/data
case "$1" in
start) port=$3
  /sbin/mount | grep -q " on /private/tmp/pl-ram (" || { echo "RAM disk is not mounted" >&2; exit 1; }
  mkdir -p "$P/extensions" "$D"
  cat > "$P/user.js" <<JS
user_pref("extensions.autoDisableScopes", 0);
user_pref("extensions.enabledScopes", 15);
user_pref("extensions.zotero.httpServer.port", $port);
user_pref("extensions.zotero.httpServer.enabled", true);
user_pref("extensions.zotero.sync.autoSync", false);
user_pref("extensions.zotero.firstRun2", false);
user_pref("extensions.zotero.firstRunGuidance", false);
user_pref("extensions.zotero.automaticScraperUpdates", false);
user_pref("extensions.zotero.reportTranslationFailure", false);
// a fresh profile would otherwise install Zotero's word-processor plugins into the user's Word and LibreOffice
user_pref("extensions.zoteroMacWordIntegration.skipInstallation", true);
user_pref("extensions.zoteroOpenOfficeIntegration.skipInstallation", true);
user_pref("app.update.enabled", false);
user_pref("app.update.auto", false);
user_pref("extensions.update.enabled", false);
user_pref("extensions.zotero.debug.log", false);
JS
  printf '%s' "$HERE/test/driver" > "$P/extensions/ft-test-driver@changlinwu.zotero"
  printf '%s' "$HERE" > "$P/extensions/file-transfer@changlinwu.zotero"
  [ -n "${BRIDGE_XPI:-}" ] && cp "$BRIDGE_XPI" "$P/extensions/claude-bridge@zotero-claude-bridge.xpi"
  nohup /Applications/Zotero.app/Contents/MacOS/zotero -profile "$P" -datadir "$D" -no-remote ${ZFLAGS:-} > "$R/$name/log.txt" 2>&1 &
  echo $! > "$R/$name/pid"; echo "pid $(cat "$R/$name/pid")" ;;
stop) kill "$(cat "$R/$name/pid")" 2>/dev/null || true ;;
esac
