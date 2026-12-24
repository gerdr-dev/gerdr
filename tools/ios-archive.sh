#!/bin/sh
# tools/ios-archive.sh <team id> <build number>: build/ios/Gerdr.xcarchive, ready for TestFlight, and the options file for
# the upload (docs/dev/IOS.md "TestFlight"). Local: nothing goes to Apple.
#
# Xcode would sign an archive with a development profile, which Apple only makes for a team with a registered iPhone, so
# this one is built unsigned; the upload signs it for real. But the upload takes what the App is allowed (push, the
# Keychain part it shares with Notice/) from the signature it finds in the archive, and with none it signs the App
# without them, no warning: it installs, and never gets a notification. Hence, with GERDR_PUSH on (ios/Config.xcconfig),
# a signature of nobody ("ad hoc") here.
set -eu
team=${1:?team id} build=${2:?build number, higher than the last one uploaded}
cd "$(dirname "$0")/.."
out=build/ios
rm -rf "$out/Gerdr.xcarchive"
mkdir -p "$out"

# AppIdentifierPrefix: only signing sets it, and the App reads the name of that Keychain part from its Info.plist
xcodebuild -quiet -project ios/Gerdr.xcodeproj -scheme Gerdr -configuration Release -destination generic/platform=iOS \
	-derivedDataPath "$out/dd" -archivePath "$out/Gerdr.xcarchive" CODE_SIGNING_ALLOWED=NO \
	DEVELOPMENT_TEAM="$team" AppIdentifierPrefix="$team." CURRENT_PROJECT_VERSION="$build" archive

app=$out/Gerdr.xcarchive/Products/Applications/Gerdr.app
id=$(plutil -extract CFBundleIdentifier raw "$app/Info.plist")
push=without
if [ "$(plutil -extract GerdrPush raw "$app/Info.plist")" = YES ]; then
	push=with
	sed -e "s/\$(AppIdentifierPrefix)/$team./" -e "s/\$(GERDR_BUNDLE_ID)/$id/" -e 's/>development</>production</' \
		ios/Gerdr/Gerdr.entitlements >"$out/app.entitlements"
	codesign -f -s - "$app/PlugIns/GerdrNotice.appex"
	codesign -f -s - --entitlements "$out/app.entitlements" "$app"

	has=$(codesign -d --entitlements - --xml "$app" 2>/dev/null)
	for want in aps-environment "$team.$id.notice"; do
		case $has in *"$want"*) ;; *) echo "the archive lacks $want: notifications wouldn't work" >&2; exit 1 ;; esac
	done
	for info in "$app" "$app/PlugIns/GerdrNotice.appex"; do
		[ "$(plutil -extract GerdrNoticeGroup raw "$info/Info.plist")" = "$team.$id.notice" ] || { echo "wrong GerdrNoticeGroup in $info" >&2; exit 1; }
	done
elif [ -e "$app/PlugIns" ]; then
	echo "GERDR_PUSH is off, but the archive has $(ls "$app/PlugIns") in it" >&2
	exit 1
fi

cat >"$out/Upload.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>method</key><string>app-store-connect</string>
<key>destination</key><string>upload</string>
<key>signingStyle</key><string>automatic</string>
<key>teamID</key><string>$team</string>
<key>manageAppVersionAndBuildNumber</key><false/>
</dict></plist>
PLIST
echo "$out/Gerdr.xcarchive: $id $(plutil -extract CFBundleShortVersionString raw "$app/Info.plist") ($build), $push push"
