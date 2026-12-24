# iOS App: a thin native shell around WKWebView

**In one line**: `ios/` is the iOS counterpart of `android/` (docs/dev/ANDROID.md): a WKWebView loading your own
Gerdr's remote address, the UI reused whole, the shell only doing what the page can't. This first version is the
thin shell, passkey sign-in and LAN routing (iOS 17+); background notifications, widgets and self-update are not in
it yet (see "Not done yet" for what each would take on iOS).

```
ios/
  project.yml           XcodeGen spec; Gerdr.xcodeproj and Gerdr/Info.plist are generated, not in git
  Config.xcconfig       bundle id + team, overridden by Local.xcconfig (not in git; copy Local.xcconfig.example)
  Gerdr/
    App.swift           AppDelegate / SceneDelegate / RootViewController (address form ↔ web page)
    SetupViewController.swift   saved server picker and address form
    WebViewController.swift     WKWebView, navigation lock, bridge, loading / error covers, downloads, login overlay
    Login.swift         the device flow's HTTP (passkey through Safari)
    LanRoute.swift      LAN routing: the in-App CONNECT proxy, probing, network watching (iOS 17+)
    NativeNet.swift     add-ons' g.socket / g.fetch from the phone itself (bridge `ws` / `http`), not through the computer
    Server.swift        parsing / saving the address, origin format, local hosts; Pinned (servers without a
                        domain, their gerdr:// link) and Pin (certificate fingerprints)
    Css.swift           the page's CSS colours (rgb / oklch / #hex) → UIColor
    Look.swift          native screens' colours (same values as index.css's tokens) and controls; L(zh, en)
UI side: ui/src/lib/android.ts (isIOSApp / isApp), components/AndroidSettings.tsx (IOSSettings),
         internal/server/pairpage.html (`droid` also takes gerdrIOS)
```

The web UI inside the shell is WebKit, like Safari: what it does differently there (slides run frame by frame, the tile
switches after the slide, style recalc costs) and how to measure on an iPhone is in docs/dev/WEBKIT.md.

“Switch server” opens the phone's saved addresses, including the address already saved on upgrade. “Add server” takes
an address, the link from `gerdr remote pair`, or a `gerdr://` pairing link of a computer without a domain (see
"Pinned servers"; the Camera app's QR scanner hands those to the App directly). Each hostname keeps its own login in the persistent WKWebView data
store. Independent servers need separate hostnames to keep both logins, because HTTP cookies ignore port numbers.

## Building and installing

Needs Xcode (the Command Line Tools alone can't build for iOS) and `brew install xcodegen`.

1. `cp ios/Local.xcconfig.example ios/Local.xcconfig`, fill in your team ID and a bundle id of your own.
   A free Apple ID works: its personal team can install on your own iPhone, but the signature lasts **7 days**,
   after which the App won't open until you Run it from Xcode again. A personal team also can't take a bundle id
   anyone else registered, hence the setting.
2. `make ios` (generates the project, opens Xcode), pick your iPhone, Run. The first time, the iPhone asks you to
   trust the developer: Settings → General → VPN & Device Management. iOS 16+ also wants Developer Mode on
   (Settings → Privacy & Security).

`make ios-typecheck` type-checks the Swift without Xcode, against the Mac Catalyst UIKit / WebKit / SafariServices
that ship inside the Command Line Tools' macOS SDK. It catches API and type mistakes, not iOS-only availability or
runtime behaviour; build in Xcode before trusting a change.

### Simulator, from the command line

What was used to test it (an Intel Mac on macOS 15; any Mac with Xcode works the same):

- Xcode: the newest one the macOS allows (xcodereleases.com lists `requires`; macOS 15 stops at 26.3). Xcode 26
  comes as an "Apple silicon" and a "Universal" download with the same version and build: an Intel Mac needs
  Universal (the other gives "Bad CPU type in executable"); `xcodes install` picks whichever comes first in its list.
- Xcode 26 builds nothing for iOS, not even with `-sdk iphonesimulator`, until the platform is installed:
  `xcodebuild -downloadPlatform iOS` (~10 GB, no Apple ID).
- `cd ios && xcodegen generate`, then `xcrun simctl create … ; xcodebuild -scheme Gerdr -destination id=<udid>
  CODE_SIGNING_ALLOWED=NO build`, `simctl install / launch`, `simctl io <udid> screenshot`. The address can be set
  without typing: `simctl spawn <udid> defaults write io.github.zbysir.gerdr origin https://…` (a `/?pair=CODE` link
  works there too). A `gerdr://` pairing link: `simctl launch <udid> <bundle id> -pairLink 'gerdr://…'` (Debug
  builds; `simctl openurl` works too but leaves the system's "Open in Gerdr?" prompt, which nothing on the command
  line can tap). Logs: `simctl spawn <udid> log show --predicate 'eventMessage CONTAINS "LanRoute"'`.
- The downloaded iOS 26.3 Simulator runtime has no PingFang (only Hiragino): native screens still draw Chinese, but
  WebKit draws it as boxes. A Simulator quirk; a phone has the font.
## The bridge

Same message format as Android (JSON strings dispatched on `t`, table in docs/dev/ANDROID.md "桥"), so the page has
one code path: `ui/src/lib/android.ts` takes `window.gerdrIOS` when there is no `gerdrAndroid`. `isAndroid()` now
means Android only (keys, LAN, notifications, update); `isApp()` is either App, `isIOSApp()` iOS.

- A `WKUserScript` at document start defines `gerdrIOS` (postMessage + onmessage) **only when `location.origin` is
  the server's** and only in the main frame. `window.webkit.messageHandlers.gerdr` itself is visible to every frame
  of any page, so the handler checks again: main frame, and `frameInfo.securityOrigin` equals the server's origin.
  Agents' output is rendered in this page; nothing else may reach the shell.
- Shell → page is `evaluateJavaScript("gerdrIOS.onmessage({data: <JSON string>})")`, only after the page's hello
  and only while the web view is on the server's origin (reset on every commit).
- Messages iOS answers: `hello` (reply: `platform: "ios"`, `webauthn: false`, `scan: false`, `copyImage: true`,
  `lan` = it routes over the LAN, `net: true`), `theme`, `open`, `setup`, `login`, `appkey`, `enroll`, `copyImage`, `lan`,
  `ws` / `http` (add-ons' connections made by the phone: NativeNet.swift on URLSession, same messages as Android's
  NativeNet.kt, docs/dev/ADDONS.md); it sends `route`. Everything else is ignored, as Android ignores what it doesn't know.

## Passkey: through Safari, not in the WKWebView

WKWebView can only run WebAuthn for a domain listed in the App's **Associated Domains** entitlement
(`webcredentials:<domain>`, confirmed by the domain's `apple-app-site-association`). Two problems:

- A free Apple ID's personal team can't have that entitlement at all.
- It is baked into the signed App: a general App can't list every user's own domain. (Android has no such
  limit: assetlinks.json is checked against the signing certificate, and Gerdr serves it for its own domain.)

So the shell always says `webauthn: false`, and the pairing page's passkey button hands the job to it, through the
device flow Android already uses as its fallback (`internal/auth/cliapprove.go`, `server/appapi.go`, no server
change): the App starts a request, shows the code (already copied), and opens `/?cli` in an
**SFSafariViewController** as a half-height sheet so the code stays readable above it. That is real Safari, so the
domain's passkeys (iCloud Keychain etc.) work there: sign in there if needed, paste the code, approve with the
passkey. A sign-in with a passkey a moment before counts as the approval's step-up, so it's one Face ID if Safari
wasn't signed in yet. The App polls, gets the device token and writes it as the `gerdr_dev` cookie into the
WKWebView's cookie store (host-only, HttpOnly, SameSite=Strict, Secure, as the server's IssueCookie), then tells the
page `login{state:"done"}` and the page goes in.

- SFSafariViewController has its own cookie jar (not Safari's since iOS 11), kept across launches: the first time
  you'll sign in there with the passkey; it then stays signed in like any browser device.
- Re-verification (`reauth`) starts with the existing cookie, the server renews that device; if the cookie is no
  longer accepted (and the server was reachable), it falls back to a new device, like Android.
- The rules in Login.swift's comment (code typed by hand, never in the URL; Cookie header, not Bearer; `X-Gerdr`)
  are the same as Android's.

Settings → Remote access → passkeys (adding one, step-up) can't run inside the iOS App for the same reason. "Add in
browser" there mints a one-time handoff link (docs/dev/REMOTE.md, `auth/handoff.go`) and opens it in Safari, which
lands signed in as a new device, as fresh as the App, on that settings page: no second pairing.

**Why not passkeys inside the App, even with a paid team** (built, measured, reverted in c7c9825): the
entitlement is part of the signature, so an App given to other people can only list domains known when it was
built (several, or `*.<domain>` for subdomains, but nothing added later), and Gerdr users bring their own custom
domains. Android differs because Digital Asset Links is checked one way (the domain's assetlinks names the App's
certificate; the App declares nothing), while iOS checks both ways (the domain's apple-app-site-association names
the App *and* the App's signature names the domain). A personal team can't sign the entitlement at all ("Personal
development teams ... do not support the Associated Domains capability"). The two ways it could still come back,
neither covering a custom domain on its own: `webcredentials:*.<relay domain>` for relay-issued names, or App-only
passkeys under a fixed project domain as RP ID (each Gerdr also accepting that RP ID for credentials it registered).
So: one path for every domain, the browser device flow.

## App key: re-verify with Face ID, not the browser

Devices re-verify every `reauthHours` (24 by default), and on iOS that meant the browser flow every day. Instead
the App keeps its own key per server (`AppKey.swift`, server `internal/auth/appkey.go`, `server/appkey.go`):

- **Enroll**: right after a browser approval succeeds (new device or re-verification), or when the page sends
  `enroll` because the person chose to keep a code-paired device (the prompt after pairing or Settings → Remote
  access; whoami `appKeyFresh`: within the step-up window of the pairing or of an approval on the computer), the App makes a P-256 key in
  the Secure Enclave (`.privateKeyUsage` + `.biometryCurrentSet`: every signature needs Face ID / Touch ID, a new
  face or finger voids it) and registers the public half: `POST /api/remote/appkey/register`. Silent: making the key
  needs no Face ID. The enclave's blob goes in the Keychain, this device only.
- **Re-verify**: the pairing page in re-verify mode, when hello says `appKey` (enclave + biometrics) and whoami says
  this device has one, shows "verify with Face ID" and tries it once by itself; the page sends `appkey`, the shell
  does `challenge` → Face ID → `verify` and answers `appkey {state}`; done → the page goes in. Failure (key voided,
  cancelled) leaves the browser approval below.
- **Why it isn't weaker**: the server only accepts a key from a device whose presence proof is minutes old (a
  passkey, an approval, a pairing; registering one makes a temporary pairing-code device permanent), so a stolen cookie can't plant
  its own key and skip re-verification. The signature covers `gerdr-appkey-v1\n<host>\n<device id>\n<nonce>`: the
  nonce is single-use (2 min), bound to the device, and the host stops a look-alike server from reusing what it
  collects; the App also refuses a challenge whose host isn't the one it was pointed at. Wrong signatures count
  against the remote rate limit. It renews `VerifiedAt` only: `PasskeyAt` (needed to add another passkey) stays a
  real passkey (or what an approval / a pairing code wrote).
- `challenge` / `verify` are public paths (a device due for re-verification reaches nothing else; the cookie still
  identifies it). Revoking the device drops its key.
- Android could use the same endpoints (Android Keystore / StrongBox + BiometricPrompt); not done, since its App
  can already use passkeys in place.
- **Trying it** without waiting a day: `gerdr remote reverify <device id>` (ids: `gerdr remote devices`) makes the
  device due at once. The first time the App has no key yet, so re-verify through the browser (that enrolls one), then
  reverify again and reopen the App: Face ID comes up by itself. Verified on an iPhone X / iOS 16.7: the device got its
  key at the approval, and Face ID renewed `verifiedAt` with `passkeyAt` untouched.

## LAN routing: same origin, another route (iOS 17+)

Android's design unchanged (docs/dev/ANDROID.md "局域网直连", the three rules in LanRoute.swift's comment); only the
plumbing differs:

- iOS 17 added `WKWebsiteDataStore.proxyConfigurations`: the data store sends **only the server's domain**
  (`matchDomains`) to an HTTP CONNECT proxy on 127.0.0.1 in the App (an `NWListener`). The proxy accepts CONNECTs to
  exactly that host:port (403 otherwise) and dials the LAN port once a probe passed, the domain otherwise. WebKit
  does TLS end to end and checks the certificate against the domain, so cookies, passkeys and the Host whitelist
  are untouched. `allowFailover`: if the proxy is gone, WebKit connects directly, i.e. the relay.
- Probe: `NWConnection` with TLS, SNI = the domain, and a verify block evaluating the chain with
  `SecPolicyCreateSSL(true, domain)`, so a valid certificate for another name fails. LAN probes and dials are pinned
  to Wi-Fi (`requiredInterfaceType`), Android's dual-network lesson; tailnet addresses (100.64/10) are not, the VPN
  is its own interface (ANDROID.md "Over a tailnet"); nor are global IPv6 ones, reached over cellular (ANDROID.md
  "Over IPv6"). Candidates are probed in parallel, first one through wins.
- Before the first load the proxy probes last time's candidates (cached per host in UserDefaults, ≤1.5 s), so the
  page and the terminal's WebSocket start on the LAN at home. The page reports fresh candidates after hello and when
  it becomes visible; `NWPathMonitor` changes and coming to the foreground re-probe (drop first); relaying on Wi-Fi
  retries every 20 s.
- The first probe makes iOS ask for **Local Network** access (NSLocalNetworkUsageDescription). Denied, or the macOS
  firewall on the Mac blocking port 7878: no error anywhere, the App simply stays on the relay.
- Back in front after more than 20 s, every open tunnel is closed (`LanRoute.renew`): one held through the suspension
  can be dead without a sign, and WebKit goes on using it. Measured 2026-12-24 on macOS with LanRoute.swift and a real
  WKWebView, the direct connection cut silently between two page loads: the second took 13 s, with `renew` 0.03 s. (Not
  run on an iPhone.) Connect's sessions look after themselves (CONNECT.md, waking up). Android: ANDROID.md
  "Connections that died in the background".
- A suspended App can lose its listening socket: the listener restarts and the WebView gets the new port (`onProxy`).
- Before iOS 17, or on an IP / http address, there's no proxy: everything goes the usual way and hello says `lan:
  false`, so the page hides the LAN / relay label.

Tested without an iPhone: LanRoute.swift only needs Network / Security / Foundation, so a small macOS program built
around the same file, with `curl --proxy` / `openssl s_client -proxy` in WebKit's place, checked against a real Gerdr:
relay before candidates; LAN after the probe (curl verified the domain's certificate on the LAN port); other hosts
refused; candidates with the wrong certificate (the router, port 7870) rejected; an idle relay TLS session cut 0.1 s
after the probe passed; a second launch probing the cached candidate before the first request. What that can't cover
is WebKit itself honouring the proxy configuration (WebSocket included); check the label on a device.

**The iOS Simulator can't show it.** There, any `proxyConfigurations` fails before connecting with NSURLErrorBadURL
(-1000, stream error 22 = EINVAL), in WebKit and in a plain URLSession alike, with every variant tried (`127.0.0.1` as a
name or `.ipv4(.loopback)`, with or without `matchDomains`); the proxy never sees a CONNECT. The same code in a macOS
process works on both the Apple Silicon and the Intel Mac (macOS 26 and 15). With `allowFailover` the App just goes
through the relay there; the probe itself does run in the Simulator (the log shows `LanRoute: LAN … → …`).

## Pinned servers: a computer without a domain

The protocol is docs/dev/MULTIHOST.md "Phones without a domain (the App on the peer port)"; this is the App's half.
A computer with no domain and no CA certificate serves the App on its peer port, with a self-signed certificate the
App pins by fingerprint (base32 of SHA-256 over the leaf's DER, `Pin.fingerprint`, same as `remote.PeerFingerprint`).

- **The link**: `gerdr://<addr>/?pair=<code>&fp=<fp>&host=<name>&also=<addr>…&relay=<host:port>&name=<computer>`
  (`<addr>` = `-` when there is no direct address). `Pinned.parseLink` saves an entry per host (`pinned.<host>` in
  UserDefaults: pin, direct addresses, relay, name), the origin `https://<host>` goes into the server list as usual,
  and the App opens `https://<host>/?pair=<code>`: the server's own pairing flow sets the device cookie, then the
  "keep this device" prompt enrolls the App key. Pasted into "Add server", or opened from outside (the `gerdr` URL
  scheme in project.yml, so the Camera app's QR scanner opens the App); from outside with a server already on show it
  asks first, since any App can open a link.
- **The origin's name resolves nowhere** (`<fp prefix>.gerdr.invalid`, or the relay's name for this computer), so
  every connection goes through LanRoute (iOS 17+): direct candidates probed in parallel with TLS whose verify block
  checks the leaf's fingerprint against the pin (no name check; any address goes, the pin is what makes dialing it
  safe), else plain TCP to the relay address, where WebKit's own TLS sends SNI = host, which the relay routes by.
  With neither a probed address nor a relay, a CONNECT probes first instead of failing. `allowFailover` is off for
  these hosts: "directly" would be DNS for a name that isn't the computer's address.
- **WebKit's TLS**: `webView(_:didReceive:completionHandler:)` accepts the server trust only for that server's host
  and only when the leaf's fingerprint equals the pin; every other host and every other challenge is default
  handling. A refused certificate fails the load as "cancelled", which would otherwise read as a replaced navigation:
  the App shows "the certificate isn't the one it was paired with" instead.
- **App Transport Security refuses such a certificate by itself**, after the challenge above accepted it: the load fails
  with -1202. `NSAllowsArbitraryLoadsInWebContent` in project.yml is what lets it through; an exception domain for
  `gerdr.invalid` isn't enough, as behind a relay the host is the relay's name. The Simulator never showed it: it opens
  IP addresses, which `NSAllowsLocalNetworking` exempts. Found 2026-12-23 with a macOS program around LanRoute.swift and
  a real WKWebView with the App's ATS settings (macOS applies the same rules, and its WebKit takes the proxy): page,
  cookie, WebSocket and a port frame all load with the key, nothing does without.
- **Port subdomains** (`8765.<host>`, REMOTE.md "Frames inside the page"): `Pinned.covers`, as Android's `Pinned.base`.
- **Back from being suspended**, GConnect's local ports may be gone like the proxy's own: `foreground` calls the node's
  `Resume`, which listens on the same ports again.
- **Candidates**: the page's `lan` message carries `{origins, pinned: true, relay}` (`https://ip:7877`, `host:port`);
  they go to LanRoute and refresh the saved entry, so the next launch probes current addresses first.
- **The App's own requests** (App key register / challenge / verify, the device flow) can't use URLSession: the name
  doesn't resolve and the certificate is self-signed. For pinned servers they're made by the page's fetch in an
  isolated script world (`callAsyncJavaScript` in `.defaultClient`, which the page's scripts can't patch), over
  whatever route WebKit has, with the cookie WebKit holds (`WebViewController.makeLogin`).
- **Before iOS 17 and in the Simulator** (no working WebKit proxy, see "LAN routing") the App opens `https://<first
  direct address>/` itself, pin still checked. That is a different origin per address: a changed address means
  pairing again, and a computer reachable only through its relay can't be used there (the App says so). The address
  it's on stays first when the page reports new ones.
- **Paired through Gerdr Connect** (the pin has `connect`, docs/dev/CONNECT.md "Phones"; `GConnect.swift`,
  `ConnectViewController.swift`, the Go library in `Frameworks/Gconnect.xcframework` from `make gconnect-ios`):
  LanRoute tries a probed direct address, then GConnect's local port, then the relay. Without WebKit's proxy the App
  opens `https://127.0.0.1:<that port>` instead of a direct address, the same port every launch (`connectPort.<device>`
  in UserDefaults), so such a computer works from anywhere there too. `make ios-typecheck` has no Gconnect: the calls
  in GConnect.swift are under `#if canImport(Gconnect)` and only Xcode checks them.
- **No UI file cache of our own, on purpose** (Android has one, `UiCache.kt`): Chromium refuses to store a response
  whose certificate had an error, WebKit stores it once the challenge above accepted the certificate. Measured
  2026-12-23, new process each time: the real UI in a macOS WKWebView through a CONNECT proxy to a name that doesn't
  resolve asked for 378 UI files, then 3, then none; 120 `immutable` modules in the iOS 26.3 Simulator (no proxy), 120,
  then 0, 0. Sign in when measuring: signed out, the page keeps reloading itself, which fetches style.css again each time.
- **Passkeys don't work on these origins** (no real domain, no certificate a browser trusts); the App key (Face ID)
  is the re-verification factor. Adding a relay later changes the host name: the phone has to pair again.
- Tested: in the iOS 26.3 Simulator against a throwaway Gerdr (direct path): pairing from the link, the UI loading,
  still signed in after a relaunch, a wrong fingerprint refused with that message. LanRoute's pinned routing in a
  macOS program around LanRoute.swift with `openssl s_client -proxy` / `curl --proxy` in WebKit's place: the probe
  picks the address with the right certificate (a dead one alongside), the leaf through the proxy is the pinned one,
  a wrong pin and no relay gives no connection, a wrong-certificate address falls to the relay, relay-only works,
  other hosts are refused. Not tested: WebKit itself on a device going through the proxy to a pinned host (WebSocket
  included), and the App key over the page's fetch (no Secure Enclave in the Simulator).

## Other shell duties

- **Safe area**: the UI never pads for notches / the home indicator (no `env(safe-area-inset-*)`), so the web view
  is pinned inside the safe area and the strips around it take the page's background from `theme`. `theme` also
  sets the window's light / dark style, so the status bar and native sheets match the page, not the phone.
- **Navigation lock**: main-frame navigations stay on the server's origin (and local hosts, for debugging); anything
  else, `target=_blank` and `window.open` go to Safari / the system. iframes load freely (the bridge ignores them).
- **Back**: iOS has no back key. The edge swipe WebKit offers is off (`allowsBackForwardNavigationGestures`: it
  would walk the SPA's history), so a swipe in from the left edge reaches the page, which takes it as Android's back
  while the Labs switch `backOpensMenu` is on (ui `lib/android.ts` watchEdgeSwipe). Page-side on purpose: it works
  with the App as installed, no shell release.
- **TLS**: default handling, except a pinned server's certificate checked against its fingerprint ("Pinned
  servers"). Never accept a certificate unconditionally: this page drives agents with full access to the computer.
- **Downloads**: files sit behind the device cookie only this WebView has, so they download here (`WKDownload`, on
  `?download=1` / `Content-Disposition: attachment` or what WebKit can't show) and the file goes to the share sheet
  (Save to Files, AirDrop…). Opening in Safari would be a 401.
- **File picking**: WKWebView's own picker for `<input type=file>`; Info.plist has the camera / microphone usage
  strings, without which iOS kills the App when "Take Photo" is tapped.
- **alert / confirm / prompt**: implemented with UIAlertController; WKWebView's default is to show nothing and
  answer "no".
- **Web process killed** in the background (memory pressure): reload.
- The UA gets `GerdrApp/<version>`, so the device list says "iPhone · App" (`auth.LabelFromUA`).
- Debug builds set `isInspectable`: Safari → Develop → your iPhone shows the page's console.

## Not done yet

- **Background notifications**: built on a branch and put off before going live, see
  [todo/ios-push.md](todo/ios-push.md). iOS doesn't let an App keep long-polling in the background; it needs APNs pushes,
  i.e. a paid account and a push relay between each Gerdr and Apple. Local notifications while the App is open work
  without that.
- **Widgets, self-update**: a widget needs an App Group and a background refresh; updating is reinstalling from Xcode
  (or TestFlight with a paid account).
- **Scanning the pairing QR in the App**: hello says `scan: false`. The Camera app's scanner opens Safari for an
  `https://…/?pair=` link, and the App itself for a `gerdr://` one (the URL scheme).
