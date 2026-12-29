#!/bin/sh
# Pack the plugin (.xpi). No compile step: it only zips the files.
#   ./build.sh            -> dist/
#   OUT=/some/dir ./build.sh
set -e
cd "$(dirname "$0")"
VERSION=$(python3 -c "import json;print(json.load(open('manifest.json'))['version'])")
OUT="${OUT:-dist}"; mkdir -p "$OUT"
XPI="$OUT/zotero-file-transfer-$VERSION.xpi"
[ -e "$XPI" ] && { echo "$XPI is already there; raise the version in manifest.json or move it away" >&2; exit 1; }
zip -q -X -r "$XPI" manifest.json bootstrap.js prefs.js icon.svg src content LICENSE
echo "Built $XPI"
# updates.json lets Zotero update the plugin by itself from GitHub Releases
cat > "$OUT/updates.json" <<JSON
{
  "addons": {
    "file-transfer@changlinwu.zotero": {
      "updates": [
        {
          "version": "$VERSION",
          "update_link": "https://github.com/ChanglinWu/zotero-file-transfer/releases/download/v$VERSION/zotero-file-transfer-$VERSION.xpi",
          "update_hash": "sha256:$(shasum -a 256 "$XPI" | cut -d' ' -f1)",
          "applications": { "zotero": { "strict_min_version": "10.0" } }
        }
      ]
    }
  }
}
JSON
# Install snippet with the real path, for Zotero's Tools → Developer → Run JavaScript
sed "s#/path/to/zotero-file-transfer-x.y.z.xpi#$(cd "$OUT" && pwd)/zotero-file-transfer-$VERSION.xpi#" scripts/install_via_run_javascript.js > "$OUT/install_snippet.js"
