#!/usr/bin/env bash
# Packs an edition (a product built on Gerdr, docs/dev/EDITION.md) as an App of its own name, icon and id.
#
#   tools/edition/pack.sh [--backends] <edition dir> <out dir> [darwin-arm64|darwin-x64|win32-x64 …]     (default: this Mac)
#
# --backends: only the backend, for an update that doesn't need more (feed.sh): <name>-<version>-<platform>.br, and the
# program itself in backend-<platform>/ (signed; notarize the Macs' with desktop/notarize.sh --backends).
#
# The edition's folder: edition.json, icon.png (1024×1024, the App's icon; icon-mac.png with macOS's margins, if it has
# one), icon.svg (the page's), addons/, and programs per platform in bin-<platform>/ (they become the App's edition/bin).
# Signed as a local build is (desktop/sign-id.sh --release-first); not notarized (desktop/notarize.sh does that).
#
# Its own script, on top of pack.js and installer.nsi as they are, instead of parameters in package.sh: those files are
# in Gerdr's shell id (tools/shell-id.sh), so a change for an edition would cost every Gerdr user a whole download.
set -euo pipefail
ONLY=
[ "${1:-}" != --backends ] || { ONLY=1; shift; }
ED=$(cd "$1" && pwd)
mkdir -p "$2"
OUT=$(cd "$2" && pwd)
shift 2
cd "$(dirname "$0")/../.."
[ $# -gt 0 ] || set -- "darwin-$(uname -m | sed 's/x86_64/x64/')"
field() { node -p 'const v = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"))[process.argv[2]]; v ?? ""' "$ED/edition.json" "$1"; }
NAME=$(field name)
ID=$(field id)
PUBLISHER=$(field publisher)
PUBLISHER=${PUBLISHER:-$NAME}
SLUG=${NAME// /-}
# Gerdr's own version, also in what people see: add-ons compare the version they need with it
VERSION=${VERSION:-$(git describe --tags --always --dirty)}
VERSION=${VERSION#v}
# What is outside the backend here is also the edition: its files, and this script
SHELL_ID=$(tools/edition/shell-id.sh "$ED")
SIGN_ID=$(./desktop/sign-id.sh --release-first)
export GERDR_SIGN_ID="${SIGN_ID:--}"
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT

make ui >/dev/null
[ -d desktop/node_modules/electron ] || (cd desktop && npm ci --no-audit --no-fund)

sign() { # path, then more codesign options
  local f=$1
  shift
  case "$SIGN_ID" in "Developer ID Application: "*) set -- "$@" --options runtime --timestamp ;; esac
  codesign --force --sign "$GERDR_SIGN_ID" "$@" "$f"
}

backend() { # GOOS GOARCH file. Checked first: a broken edition.json is an App that doesn't open
  GOOS=$1 GOARCH=$2 go build -trimpath -ldflags "-s -w -X github.com/gerdr-dev/gerdr/internal/version.Version=$VERSION" -o "$3" ./cmd/gerdr
}
go run ./tools/edition/check "$ED"

put_edition() { # platform, resources dir
  mkdir -p "$2/edition"
  rsync -a --exclude .DS_Store --exclude '/bin-*' --exclude /icon.png --exclude /icon-mac.png "$ED/" "$2/edition/"
  if [ -d "$ED/bin-$1" ]; then mkdir -p "$2/edition/bin" && cp "$ED/bin-$1/"* "$2/edition/bin/"; fi
}

mac() { # arm64 | x64
  local arch=$1 goarch=${1/x64/amd64} res="$TMP/mac-$1" set="$TMP/icon.iconset" src="$ED/icon.png" s
  [ ! -f "$ED/icon-mac.png" ] || src="$ED/icon-mac.png"
  mkdir -p "$res" "$set"
  for s in 16 32 128 256 512; do
    sips -z $s $s "$src" --out "$set/icon_${s}x${s}.png" >/dev/null
    sips -z $((s * 2)) $((s * 2)) "$src" --out "$set/icon_${s}x${s}@2x.png" >/dev/null
  done
  iconutil -c icns "$set" -o "$TMP/icon.icns"
  backend darwin "$goarch" "$res/gerdr"
  sign "$res/gerdr" --identifier "$ID.backend"
  node desktop/pack.js darwin "$arch" "$NAME" "$ID" "$VERSION" "$(git rev-parse --short HEAD)" "$SHELL_ID" "$TMP/icon.icns" "$TMP/out" "$res/gerdr" >/dev/null
  local app="$TMP/out/$NAME-darwin-$arch/$NAME.app"
  # After pack.js signed what is inside: electron-packager would sign each picture and script of the edition as a program.
  # Then only the App's own seal is made again, with what it was signed with.
  put_edition "darwin-$arch" "$app/Contents/Resources"
  for s in "$app/Contents/Resources/edition/bin/"*; do [ -f "$s" ] && sign "$s" --identifier "$ID.$(basename "$s")"; done
  plutil -replace NSHumanReadableCopyright -string "$PUBLISHER" "$app/Contents/Info.plist"
  case "$SIGN_ID" in
    "Developer ID Application: "*) sign "$app" --preserve-metadata=entitlements ;;
    *)
      find "$app/Contents/Frameworks" -maxdepth 1 \( -name '*.app' -o -name '*.framework' \) | while read -r s; do sign "$s" --deep; done
      sign "$app"
      ;;
  esac
  codesign --verify --deep --strict "$app"
  local dmg="$OUT/$SLUG-$VERSION-mac-$arch.dmg" vol="$TMP/vol-$arch"
  mkdir -p "$vol"
  ditto "$app" "$vol/$NAME.app"
  ln -s /Applications "$vol/Applications"
  rm -f "$dmg"
  hdiutil create -volname "$NAME" -srcfolder "$vol" -ov -format ULMO "$dmg" >/dev/null
  case "$SIGN_ID" in "Developer ID Application: "*) codesign --force --sign "$SIGN_ID" --timestamp "$dmg" ;; esac
  rm -rf "$OUT/mac-$arch"
  mkdir -p "$OUT/mac-$arch"
  mv "$app" "$OUT/mac-$arch/"
  echo "$OUT/mac-$arch/$NAME.app"
  echo "$dmg ($(du -h "$dmg" | cut -f1 | tr -d ' '))"
}

win() { # x64: Windows on Arm runs it emulated
  command -v makensis >/dev/null || { echo "the Windows installer needs makensis (brew install makensis)" >&2; exit 1; }
  local res="$TMP/win" loc=en_US.UTF-8
  mkdir -p "$res"
  backend windows amd64 "$res/gerdr.exe"
  go run ./desktop/mkico "$res/icon.ico" "$ED/icon.png" 16 24 32 48 64 256
  go run ./desktop/mkico -bmp "$res/setup.ico" "$ED/icon.png" 16 32 48
  node desktop/pack.js win32 x64 "$NAME" "$ID" "$VERSION" "$(git rev-parse --short HEAD)" "$SHELL_ID" "$res/icon.ico" "$TMP/out" "$res/gerdr.exe" >/dev/null
  local app="$TMP/out/$NAME-win32-x64" setup="$OUT/$SLUG-$VERSION-windows-x64-setup.exe"
  put_edition win32-x64 "$app/resources"
  # The two places pack.js and installer.nsi name Gerdr as the maker
  node tools/edition/winmeta.js "$app/$NAME.exe" "$PUBLISHER"
  # and it closes a running App before it touches a file (running.nsh), installing and uninstalling
  sed -e "s/\"Publisher\" \"Gerdr\"/\"Publisher\" \"$PUBLISHER\"/" \
    -e "s|^Page instfiles|&\\
!include \"$PWD/tools/edition/running.nsh\"|" \
    -e "s|^  SetOutPath \"\$INSTDIR\"|  Call CloseApp\\
&|" \
    -e "s|^  RMDir /r \"\$INSTDIR\"|  Call un.CloseApp\\
&|" desktop/installer.nsi >"$TMP/installer.nsi"
  [ "$(grep -cE '"Publisher" "'"$PUBLISHER"'"|^!include .*running.nsh|^  Call (un\.)?CloseApp$' "$TMP/installer.nsi")" = 4 ] || { echo "installer.nsi changed: the edition's lines have no place in it" >&2; exit 1; }
  rm -f "$setup"
  [ "$(uname)" = Darwin ] || loc=C.UTF-8
  LC_ALL=$loc LANG=$loc makensis -V2 "-DSRC=$app" "-DOUT=$setup" "-DICON=$res/setup.ico" "-DVERSION=$VERSION" \
    "-DNAME=$NAME" "-DREGKEY=$ID" "$TMP/installer.nsi"
  echo "$setup ($(du -h "$setup" | cut -f1 | tr -d ' '))"
}

only() { # platform, GOOS, GOARCH, file name
  local dir="$OUT/backend-$1"
  mkdir -p "$dir"
  backend "$2" "$3" "$dir/$4"
  [ "$2" != darwin ] || sign "$dir/$4" --identifier "$ID.backend"
  node desktop/compress.js "$dir/$4" "$OUT/$SLUG-$VERSION-$1.br"
  echo "$OUT/$SLUG-$VERSION-$1.br"
}

if [ -n "$ONLY" ]; then
  for p in "$@"; do
    case $p in
      darwin-arm64 | darwin-x64) only "$p" darwin "$(echo "${p#darwin-}" | sed s/x64/amd64/)" gerdr ;;
      win32-x64) only "$p" windows amd64 gerdr.exe ;;
      *) echo "unknown platform: $p" >&2; exit 1 ;;
    esac
  done
  exit
fi

for p in "$@"; do
  case $p in
    darwin-arm64 | darwin-x64) mac "${p#darwin-}" ;;
    win32-x64) win ;;
    *) echo "unknown platform: $p" >&2; exit 1 ;;
  esac
done
