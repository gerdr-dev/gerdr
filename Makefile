# gerdr: one Go binary + the desktop App (Electron, macOS and Windows: desktop/).
# 界面是 ui/ 下的源码，没有打包环节（internal/uisite）：
# 编二进制时把 ui/ 原样拷进去内嵌，第一次启动装到 ~/.gerdr/ui，之后谁改那份源码界面就跟着变。
VERSION ?= $(shell git describe --tags --always --dirty 2>/dev/null || echo 0.1.0-dev)
LDFLAGS := -s -w -X github.com/gerdr-dev/gerdr/internal/version.Version=$(VERSION)
UISNAP := internal/webui/ui

.PHONY: gconnect-android gconnect-ios all ui rescue sync-ui build test typecheck fmt test-e2e app dmg win icon install clean dev ios ios-archive ios-project ios-typecheck

all: build

# 内嵌的那份界面：只拷源码和配置，不要 node_modules（类型检查用的）。
ui:
	rm -rf $(UISNAP) && mkdir -p $(UISNAP)
	rsync -a --exclude node_modules --exclude '.git' --exclude '*.tsbuildinfo' --exclude '.gerdr-ui.json' --exclude .DS_Store --exclude 'packages/**/dist' ui/ $(UISNAP)/
	touch $(UISNAP)/.gitkeep
	date +%s > $(UISNAP)/.gerdr-ui-built

# Puts the repository's ui/ into the interface directory in use (~/.gerdr/ui by default): open Gerdr windows hot-reload,
# no packaging and no restart. The manifest goes along, so the next upgrade doesn't take it for edited by hand; one that
# was edited there isn't overwritten (to do so: go run ./cmd/gerdr ui sync ui --force).
# It takes the files as they are on disk: in a checkout other agents work in too, their unfinished edits go live with
# yours (2026-12-23). Run it from your own worktree.
sync-ui:
	go run ./cmd/gerdr ui sync ui

# 急救面板（internal/server/rescue/src，React）打成 app.js 入库：改了那边的源码跑一下（要 ui/node_modules）。
rescue:
	go generate ./internal/server

build: ui
	go build -ldflags '$(LDFLAGS)' -o bin/gerdr ./cmd/gerdr

test:
	go vet ./...
	go test ./...

# 界面的类型检查（要先在 ui/ 里装一次开发依赖：cd ui && pnpm install）。运行界面不需要它。
typecheck:
	cd ui && npx tsc --noEmit
	ui/node_modules/.bin/tsc -p internal/server/rescue/tsconfig.json
	cd ui && node_modules/.bin/prettier --check 'src/**/*.{ts,tsx}' 'packages/*/src/**/*.{ts,tsx}' --log-level warn || { echo '格式不对：跑 make fmt'; exit 1; }

# 界面全量 prettier（用 ui/node_modules 里钉死版本的那个，在 ui/ 里跑才读得到 .prettierrc.json / .prettierignore）
fmt:
	cd ui && node_modules/.bin/prettier --write 'src/**/*.{ts,tsx}' 'packages/*/src/**/*.{ts,tsx}' --log-level warn

# 对着真的 claude / codex 跑（花钱、要登录）
test-e2e:
	GERDR_E2E=codex go test ./internal/agenthost/ -run E2E -v -count=1
	GERDR_E2E=claude go test ./internal/agenthost/ -run E2E -v -count=1

# Desktop App, as the release builds it (NAME=Gerdr, the real App's id): app = this Mac's arch in
# desktop/dist/<arch>/Gerdr.app (+ dmg); dmg = both arches; win = the Windows installer (desktop/dist/win). The App is
# Electron again since 2026-11-18 (docs/dev/WHY-ELECTRON-COMEBACK.md); the Lightron shells are gone.
HOST_ARCH := $(shell uname -m | sed 's/x86_64/amd64/')
# Signed like a release when this Mac has that certificate (desktop/sign-id.sh --release-first says why; its timestamp
# needs the network). Offline: GERDR_SIGN_ID="Gerdr Local Signing" make install
MAC_APP = GERDR_SIGN_ID="$${GERDR_SIGN_ID:-$$(./desktop/sign-id.sh --release-first)}" NAME=Gerdr ID=io.github.zbysir.gerdr VERSION=$(VERSION) desktop/package.sh
app:
	ARCH=$(HOST_ARCH) $(MAC_APP)

dmg:
	$(MAC_APP)

win:
	NAME=Gerdr ID=io.github.zbysir.gerdr VERSION=$(VERSION) desktop/package-win.sh

# 安卓 App（android/，设计见 docs/dev/ANDROID.md）。要 Android SDK（sdk.dir 写在 android/local.properties）和 JDK 17–21
# （AGP 不认更新的 JDK）。apk = 正式包，用 ~/.android-release/gerdr.jks 签（它的指纹写死在 config.OfficialAndroidCert：
# 换钥匙 App 里就刷不了 passkey）；apk-debug = 调试包（debug 钥匙签，和正式包不能互相覆盖安装）。
ANDROID_JAVA ?= /opt/homebrew/opt/openjdk@21/libexec/openjdk.jdk/Contents/Home
# APK_VERSION 只认 主.次.修（versionCode 按它算、只能往上走，系统拿它判「是不是升级」）；VERSION 是 git describe，不能直接用
APK_VERSION ?= 0.1.0
# Gerdr Connect for the Apps (mobile/gconnect, docs/dev/CONNECT.md "Phones"), built by gomobile into an .aar the App
# links (android/app/libs, not in git). Needs the NDK (sdkmanager 'ndk;28.2.13676358') and
# gomobile and gobind at the x/mobile version go.mod pins (`go install golang.org/x/mobile/cmd/{gomobile,gobind}@<v>`). -androidapi = the App's minSdk. -checklinkname=0: pion lists
# network interfaces on Android with github.com/wlynxg/anet, which reaches into the net package by linkname (Go's
# netlink route is closed to Apps there), and the linker refuses that since Go 1.23 unless told otherwise.
ANDROID_SDK ?= $(shell sed -n 's/^sdk.dir=//p' android/local.properties)
ANDROID_NDK ?= $(lastword $(sort $(wildcard $(ANDROID_SDK)/ndk/*)))
GOMOBILE ?= $(shell go env GOPATH)/bin/gomobile
gconnect-android:
	mkdir -p android/app/libs
	ANDROID_HOME=$(ANDROID_SDK) ANDROID_NDK_HOME=$(ANDROID_NDK) JAVA_HOME=$(ANDROID_JAVA) $(GOMOBILE) bind -target=android/arm64,android/arm,android/amd64 \
		-androidapi 28 -trimpath -ldflags='-s -checklinkname=0' -o android/app/libs/gconnect.aar ./mobile/gconnect
	@ls -l android/app/libs/gconnect.aar

apk: gconnect-android
	cd android && JAVA_HOME=$(ANDROID_JAVA) ./gradlew assembleRelease -PappVersion=$(APK_VERSION)
	@ls -l android/app/build/outputs/apk/release/app-release.apk

apk-debug: gconnect-android
	cd android && JAVA_HOME=$(ANDROID_JAVA) ./gradlew assembleDebug
	@ls -l android/app/build/outputs/apk/debug/app-debug.apk

# iOS App (ios/, design in docs/dev/IOS.md). ios-project writes ios/Gerdr.xcodeproj from ios/project.yml (needs
# `brew install xcodegen`); ios opens it in Xcode, where you pick your iPhone and press Run. ios-typecheck checks the
# Swift without Xcode, against the Mac Catalyst UIKit / WebKit that ship with the Command Line Tools (no Gconnect
# there: GConnect.swift's calls are left out of that check, Xcode checks them).
# gconnect-ios: Gerdr Connect's Go library as a static xcframework (ios/Frameworks, not in git); needs Xcode and
# gomobile. -iosversion = the App's deployment target.
IOS_SDK = $(shell xcrun --sdk macosx --show-sdk-path)
gconnect-ios:
	$(GOMOBILE) bind -target=ios,iossimulator -iosversion 16.0 -trimpath -ldflags='-s -checklinkname=0' \
		-o ios/Frameworks/Gconnect.xcframework ./mobile/gconnect

ios-project:
	cd ios && xcodegen generate

ios: gconnect-ios ios-project
	open ios/Gerdr.xcodeproj

# For TestFlight: make ios-archive TEAM=<team id> BUILD=<higher than the last>. Local; the upload is a step of its own
# (docs/dev/IOS.md "TestFlight")
ios-archive: gconnect-ios ios-project
	tools/ios-archive.sh $(TEAM) $(BUILD)

ios-typecheck:
	swiftc -typecheck -swift-version 5 -target arm64-apple-ios16.4-macabi -sdk $(IOS_SDK) \
		-F $(IOS_SDK)/System/iOSSupport/System/Library/Frameworks -I $(IOS_SDK)/System/iOSSupport/usr/lib/swift ios/Gerdr/*.swift ios/Shared/*.swift ios/Notice/*.swift

# 从 ui/public/icon.svg 重新生成 App 图标（desktop/res/icon.png 入库，打包时不需要 rsvg-convert —— Windows 包在任何机器上都能打）。
# 照 macOS 图标的网格：1024 的画布里图形占中间 824，四周各留 100，不然在 Dock 里比别的图标大一圈。要 brew install librsvg。
icon:
	rsvg-convert -w 824 -h 824 --page-width 1024 --page-height 1024 --left 100 --top 100 ui/public/icon.svg -o desktop/res/icon.png

# 开发：界面直接用仓库里的 ui/（改了立刻热更新），数据放在单独的目录里，别和自己日常用的那份混。
dev:
	GERDR_UI=$(CURDIR)/ui GERDR_DIR=$(HOME)/.gerdr-dev GERDR_PORT=7871 go run ./cmd/gerdr --open

clean:
	rm -rf bin build $(UISNAP)
	mkdir -p $(UISNAP) && touch $(UISNAP)/.gitkeep

# Creates the local code signing identity (desktop/sign-id.sh) builds sign with, so macOS privacy grants (the remote
# screen's Screen Recording / Accessibility) survive rebuilds. Once per machine.
signing-id:
	./desktop/sign-id.sh --create

# Puts this Mac's build in /Applications (package.sh install: the App already there goes to the Trash; it copies next
# to the target and renames into place, since App Management can stop a copy into /Applications halfway). Builds the
# working tree as it is, uncommitted changes included. Never restart Gerdr after it (CLAUDE.md).
install:
	ARCH=$(HOST_ARCH) $(MAC_APP) install
	mkdir -p $(HOME)/.local/bin
	ln -sf /Applications/Gerdr.app/Contents/Resources/gerdr $(HOME)/.local/bin/gerdr
	@echo "installed: /Applications/Gerdr.app, CLI ~/.local/bin/gerdr"
