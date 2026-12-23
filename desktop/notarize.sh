#!/usr/bin/env bash
# Run before publishing (and before feed.sh hashes the stapled images).
# Usage: desktop/notarize.sh desktop/dist/*.dmg
#        desktop/notarize.sh --backends desktop/bin/gerdr-{arm64,x64}
set -euo pipefail
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
auth=(--keychain-profile "${GERDR_NOTARY_PROFILE:-gerdr-notary}")
if [[ -n "${GERDR_NOTARY_KEYCHAIN:-}" ]]; then
  auth+=(--keychain "$GERDR_NOTARY_KEYCHAIN")
fi

[[ $# -gt 0 ]] || exit 2
requirement='anchor apple generic and certificate leaf[field.1.2.840.113635.100.6.1.13] exists'
if [[ "$1" == --backends ]]; then
  shift
  # An unchanged shell reuses last release's DMGs. Apple still needs the
  # new signed executables. Raw Mach-O files cannot have tickets stapled.
  [[ $# -gt 0 ]] || exit 2
  for b in "$@"; do
    codesign --verify --strict -R="$requirement" "$b"
  done
  /usr/bin/zip -jq "$tmp/backends.zip" "$@"
  set -- "$tmp/backends.zip"
else
  # The notary service scans nested apps and executables in the disk image.
  for dmg in "$@"; do
    [[ "$dmg" == *.dmg && -f "$dmg" ]] || exit 2
    codesign --verify --strict -R="$requirement" "$dmg"
  done
fi

# Submit both architectures before waiting so they can be processed together.
for file in "$@"; do
  echo "Submitting $file for notarization"
  xcrun notarytool submit "$file" "${auth[@]}" --no-wait -f json | tee "$tmp/${file##*/}.json"
done
for file in "$@"; do
  id=$(plutil -extract id raw "$tmp/${file##*/}.json")
  xcrun notarytool wait "$id" "${auth[@]}" --timeout 2h -f json | tee "$tmp/result.json"
  if [[ $(plutil -extract status raw "$tmp/result.json") != Accepted ]]; then
    xcrun notarytool log "$id" "${auth[@]}" >&2
    exit 1
  fi
  if [[ "$file" == *.dmg ]]; then
    xcrun stapler staple "$file"
    xcrun stapler validate "$file"
    spctl --assess --type open --context context:primary-signature --verbose=2 "$file"
  fi
done
