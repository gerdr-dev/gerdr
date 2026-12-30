#!/usr/bin/env bash
# Prints an edition's shell id: a hash of what its App has besides the Go backend. The same id = the backend alone is
# enough for an update (docs/dev/UPDATE.md), another one = the whole package.
#   tools/edition/shell-id.sh <edition dir>
# Every bin-<platform>/ counts, whichever is being packed: a release has one id for all platforms, so the folder must be
# complete each time. Not the add-ons when they come from a web store (addonSeed): they update by themselves, and an App
# with an older copy in it isn't behind.
set -euo pipefail
ED=$(cd "$1" && pwd)
SEED=$(node -p 'JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).addonSeed ?? ""' "$ED/edition.json")
SEED=${SEED#./}
cd "$(dirname "$0")/../.."
{
  tools/shell-id.sh
  cat tools/edition/pack.sh tools/edition/running.nsh tools/edition/winmeta.js
  cd "$ED" && find . -type f ! -name .DS_Store | LC_ALL=C sort | while read -r f; do
    case "$f" in "./${SEED:-/}/"*) continue ;; esac
    echo "$f"
    cat "$f"
  done
} | shasum -a 256 | cut -c1-16
