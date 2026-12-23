# Automate iOS TestFlight uploads

The macOS release already uses Developer ID signing and notarization (see [UPDATE.md](../UPDATE.md)).
iOS needs its own Apple Distribution identity and an App Store Connect API key. Keep the signing credentials in
Actions secrets. Uploading a build to TestFlight is separate from submitting the app for public review.

**iOS, how**: add a release.yml job on macos-latest: `cd ios && xcodegen generate`, `xcodebuild archive` with automatic
signing (`-allowProvisioningUpdates` + the API key, so no profiles kept by hand), `xcodebuild -exportArchive` with
method app-store-connect, upload with `xcrun altool --upload-app` (or fastlane pilot). Check the runner's Xcode can build
for the iOS SDK (IOS.md: Xcode 26 needs the iOS platform downloaded first).

**iOS limits that stay**: no .ipa on GitHub Releases for anyone to install like the apk. Distribution is TestFlight
(internal testers ≤100 without review, external after a light review, builds expire after 90 days), the App Store,
or Ad Hoc (registered UDIDs, 100 devices/year). Passkeys stay in Safari even with a paid team (IOS.md, "Why not
passkeys inside the App").
