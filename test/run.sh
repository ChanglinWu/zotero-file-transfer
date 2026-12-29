#!/bin/bash
# Fresh test Zotero pair on the RAM disk, then the scenarios. Usage: test/run.sh [keep]
# Each run gets new, empty profiles and data directories (A<n>, B<n>); old ones are left on the RAM disk.
set -euo pipefail
cd "$(dirname "$0")/.."
R=/private/tmp/pl-ram/zft; mkdir -p $R
n=$(( $(cat $R/run 2>/dev/null || echo 0) + 1 )); echo $n > $R/run
export ZFLAGS="${ZFLAGS--headless}" BRIDGE_XPI="${BRIDGE_XPI-$HOME/cc/zotero-claude-bridge/dist/zotero-claude-bridge-0.9.6.xpi}"
test/zotero.sh start A$n 23291 >/dev/null; test/zotero.sh start B$n 23292 >/dev/null
trap '[ "${1:-}" = keep ] || { test/zotero.sh stop A$n; test/zotero.sh stop B$n; }' EXIT
for i in $(seq 60); do
  curl -s -o /dev/null -X POST -H 'Content-Type: application/json' -d '{"code":"return 1"}' http://127.0.0.1:23291/ft-test/eval &&
  curl -s -o /dev/null -X POST -H 'Content-Type: application/json' -d '{"code":"return 1"}' http://127.0.0.1:23292/ft-test/eval && break; sleep 1; done
sleep 3
RUN=$n ~/venv_main/bin/python test/scenarios.py
