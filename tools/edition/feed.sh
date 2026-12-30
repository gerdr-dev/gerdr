#!/usr/bin/env bash
# Writes an edition's update.json from what pack.sh made (both modes), into the same folder:
#   tools/edition/feed.sh <edition dir> <out dir> <version> [the update.json that is out now] [notes.json]
# With the one that is out now and an unchanged shell id, installers missing for this version are carried over from it:
# people update with the backend alone, and a newly installed App does the same right after. Files are named relative
# to the list; a publisher who keeps them elsewhere puts https addresses in "file" (internal/selfupdate releaseURL).
# notes.json: what this version changed, for people, a few sentences by language: {"zh": "…", "en": "…"}.
set -euo pipefail
ID=$("$(dirname "$0")/shell-id.sh" "$1")
exec node -e '
const fs = require("fs"), path = require("path"), crypto = require("crypto");
const [dir, version, shell, slug, now, notes] = process.argv.slice(1);
const entry = (file) => {
  const p = path.join(dir, file);
  if (!fs.existsSync(p)) return;
  const b = fs.readFileSync(p);
  return { file, size: b.length, sha256: crypto.createHash("sha256").update(b).digest("hex") };
};
const old = now && fs.existsSync(now) ? JSON.parse(fs.readFileSync(now, "utf8")) : {};
const app = { "darwin-arm64": "mac-arm64.dmg", "darwin-x64": "mac-x64.dmg", "win32-x64": "windows-x64-setup.exe" };
const feed = { version, shell, ...(notes && { notes: JSON.parse(fs.readFileSync(notes, "utf8")) }), backend: {}, app: {} };
for (const p in app) {
  const b = entry(`${slug}-${version}-${p}.br`);
  const a = entry(`${slug}-${version}-${app[p]}`) ?? (old.shell === shell ? old.app?.[p] : undefined);
  if (b) feed.backend[p] = b;
  if (a) feed.app[p] = a;
  // Said here, not found out by the people on that platform: they would see no update. A new installer needs no backend
  // beside it: nobody has its shell yet
  if (!a) console.error(`${p}: no installer`);
  else if (!b && a.file !== `${slug}-${version}-${app[p]}`) console.error(`${p}: neither a backend nor a new installer`);
}
const text = JSON.stringify(feed, null, 1) + "\n";
fs.writeFileSync(path.join(dir, "update.json"), text);
process.stdout.write(text);
' "$2" "${3#v}" "$ID" "$(node -p 'JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).name.replaceAll(" ", "-")' "$1/edition.json")" "${4:-}" "${5:-}"
