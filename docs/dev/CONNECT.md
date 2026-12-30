# Gerdr Connect: sign in with Google, computers reach each other by hole punching

Two computers signed in to one Google account find each other and talk directly through NAT hole punching, or
through a TURN relay when punching fails; no domain, no relay of one's own, no shared network. Shaped like Tailscale,
with one difference that matters: the account only lets a device knock, it doesn't let it in.

```
console Gerdr ──wss── control plane (connect.gerdr.dev: Google sign-in, device list, mailbox) ──wss── host Gerdr
      │                                                                                                │
      └──── ICE (pion/ice: host / STUN / TURN candidates) ── QUIC (quic-go) ── stream ─────────────────┘
                      each stream: the peer port's own TLS, pinned at pairing → peerGuard
```

Code: the protocol, both halves and the server live in dialhome (`github.com/zbysir/dialhome/connect`, its
docs/CONNECT.md has the server side and deployment). Here: `internal/remote/connect.go` (sign-in, serving Connect
streams into the peer port, the pairing PAKE), `internal/peer/pin.go` (`connect:<device>` addresses),
`internal/server/connectapi.go` (`/api/connect/*`, local only), `cmd/gerdr/connect.go` (`gerdr connect`),
`ui/src/components/ConnectSettings.tsx`. Test: `internal/server/connect_test.go` (two Gerdrs, a real control plane
with a fake Google from `connect/connecttest`, ICE on this machine).

## What each part can do (designed as if the server were taken)

| Who | Holds | If taken |
|---|---|---|
| Google | the account | can sign a new device in to the account: it shows up in the list, and can't get into any computer without a code |
| Control plane | accounts, device public keys, who is online | same as Google, plus metadata (who, when, which addresses); swapping ICE credentials gains nothing (below) |
| TURN relay | nothing | ciphertext and byte counts |
| A device | its Ed25519 key (`remote/connect/connect.key`), the peer device tokens it was given | what that device could do anyway |

**The decision (the person's, 2026-12-06): every new device pairs once with a code.** Same-account auto-trust
(Tailscale's and T3 Connect's default) would make the control plane or a stolen Google account a shell on every
computer. So the account decides who appears in the list; the code typed by a person decides who gets a peer
device credential. This is Tailscale's Tailnet Lock, on by default.

T3 Connect, for comparison (read from pingdotgg/t3code, 2026-12): each host runs a Cloudflare Tunnel; TLS ends at
Cloudflare's edge ("Connect has no key exchange of its own"), the relay mints bootstrap credentials, same-account
devices are trusted unless device approval is turned on. Its sign-in flow (loopback + PKCE for the CLI) is what we
copied; the transport and trust model are not.

## The data path

- **ICE** finds a path: host candidates (LAN, tailnet), server-reflexive (STUN on the connector), relayed (TURN).
  Signalling (credentials, trickled candidates) goes through the control plane's mailbox, which only forwards between
  devices of one account.
- **QUIC** on the ICE path gives streams and congestion control. Its TLS is **not verified** (an ephemeral
  self-signed certificate): the ICE credentials came through the control plane, so nothing about this layer could be
  trusted anyway.
- **Each stream carries the peer port's own TLS**, the certificate the console pinned at pairing (the same
  `handshakePinned` as a direct or relayed address), and behind it the usual peer device cookie and `peerGuard`.
  That is what makes the control plane and the relay harmless: a swapped candidate leads to a TLS handshake against
  the wrong certificate, which fails.
- The host needs **no peer TCP port** for this (`peerPort` can be 0): `peerServingLocked` makes the TLS config and
  handler without listening.

Things learnt the hard way (all in dialhome's `connect/session.go`, measured in the tests):

- pion's controlling agent nominates one pair and keeps nominating it; if that pair stops passing packets right after
  validating, the session never comes up. Seen with a Mac's IPv6 privacy addresses and VM bridges (bridge100 from
  OrbStack / Docker): about one session in five failed. Fix: no link-local IPv6, no VM/container bridge interfaces,
  and several short attempts with a fresh agent each (IPv4 first, then IPv4 + IPv6), 30 s in total.
- The first attempt has IPv4 and IPv6 together, TURN included; the IPv4-only ones come after it. A phone on 5G
  never went direct while IPv4 came first: its IPv4 is behind carrier NAT, the IPv4-only attempt came up on TURN
  (which always works there), and the attempts with IPv6 that could have reached the computer's global IPv6 never
  ran; with no renomination the session then stays on TURN. TURN in the same attempt costs a direct path nothing:
  pion waits 2 s before nominating a relay pair. (dialhome v0.2.4 tried a direct-only attempt first instead: 5 s lost
  wherever nothing direct gets through; a phone on 5G against a computer on an office network took 9.2 s to its first
  connection, 3.7-5.0 s with this order.) The console's dial timeout for a `connect:` address is 45 s, the Apps'
  reach 40 s.
- On Android, the App's own log file (ANDROID.md "The App's log"; `adb logcat -s LanRoute GoLog` for the last minutes) says per connection how long it took and which way it went, and per
  Connect session how long the control plane and the session took and whether it ended up direct or on TURN.
- Waking up, the first dial to the control plane can lose its packets while the mobile network is still coming back;
  dialhome's `connect/dial.go` starts another beside it after 2 s rather than wait 15 s for that one (17.8 s to
  reconnect, measured on a phone). What TURN refuses is in logcat too: `failed to allocate on TURN client …`.
- Outages measured in the iOS 26.3 Simulator (2026-12-23; the real App, a local control plane and computer on the same
  Mac, so no real network delay; one run each; UDP dropped and the control plane swallowed, then back). Time to a
  working `/ws`: 10 s away 0.5 s, the session survives; 35 s 6.0 s, 75 s 3.3 s; 70 s in the background and in front 3 s
  after the network was back 8.6 s. The slow ones were two waits: dialhome v0.2.12 started only four dials and then sat
  out their 15 s, and the page kept the 8 s pause it had grown to while away. With dials that keep starting (dialhome
  from v0.2.13) and `reconnectNow` resetting the pause: 0.4, 1.1 and 0.4 s. The Simulator doesn't suspend an App in the
  background: SIGSTOP the App and its WebKit processes for that (30 s: 0.4 s, 150 s: 2.6 s, before these changes).
- An App frozen in the background (Android, MIUI within seconds of leaving it) wakes with a session the other side gave
  up long ago, and can't tell from its timestamps: the kernel kept receiving meanwhile, so the packets queued in the
  sockets are read on waking and look like fresh answers. The page then hung on it for 13-30 s. dialhome's
  `connect/wake.go` notices the sleep itself (a 2 s beat coming late by the wall clock): after 33 s or more (when the
  other side's ICE has failed for sure) it ends the sessions and the control-plane connection at once and starts over;
  after less it asks for a sign of life newer than the wake. `TestFrozenProcess` does it for real (SIGSTOP). In logcat:
  `connect: didn't run for 46s`.
- A path that dies while the App is in use says nothing either. A session in use that hears nothing for 4.5 s gets
  another made beside it, and whichever answers first stays (dialhome `connect/race.go`, from v0.2.16; its comment has
  the rules that keep a bad network from ending in a storm of sessions). Being wrong costs a handshake, so there is no
  need to be sure. Things coming in aren't enough by themselves: when only what the phone sends gets lost, the
  computer's checks still arrive, so after 10 s without a sign that it hears us it counts as quiet too.
  Before, each way of dying had its own check. v0.2.14's ran when a stream was opened and rarely helped the iPhone App:
  WebKit holds on to the two connections it has (one for the page's requests, one for `/ws`) and goes on sending on them;
  the next new one came some 30 s after the path died, when ICE was about to fail anyway. iOS 26.3 Simulator,
  2026-12-24, the computer's Gerdr killed and back within a second, time to a working `/ws`: v0.2.13 33 s in three runs;
  v0.2.14 33-36 s in six runs of seven, 12.6 s once; the new rule 3.6-5.3 s in four (measured before the 10 s part was
  added). Without a phone: `TestPathDiesNothingNewOpened` (34 s → 3.8 s) and `badnet_test.go`, a phone on a simulated
  bad network.
- Long messages on /ws go to the page in 128 KB pieces (`wsPart` in server/ws.go). A browser says nothing of a message
  until it is whole, so a conversation's log of several MB on a slow line looked like a dead connection to the page's
  heartbeat: it was dropped after about 30 s and started over, for ever.
- The page says so when it may not be showing the latest, not only when `/ws` is closed (`judge` in ui/src/lib/sync.ts,
  `store.behind`, the toast in ConnStatus.tsx): disconnected, a pong not back, or a watched chat's first log frame not
  in yet on this connection, for 5 s without a break. Before, an open connection with nothing coming through it was
  silent for some 30 s, catching up after a reconnect was silent for as long as it took, and every short reconnect
  started the 5 s over. `tools/scrolltest/badnet.mjs` plays these bad lines on a debug instance.
- mDNS candidates are off: they hide host addresses behind `.local` names only resolvable on the same LAN.
- Hand devices public STUN servers besides the connector's (Cloudflare, Google): one network (the home Mac, 2026-12-07)
  got no answer from the connector's UDP at all, so it never learnt its public address and two hole-punchable NATs
  fell back to TURN over TCP. With a second STUN the same pair went direct. Also list them by IP where possible: a
  fake-ip proxy (Clash) resolves names to 198.18.x and swallows the STUN packets.
- The TURN server refuses to relay to loopback / private / link-local / CGNAT addresses: an open TURN is otherwise a
  way into the VPS's own network (cloud metadata included).

## A relay of one's own

Settings → Remote access → Gerdr Connect → **Forwarding route**, `gerdr connect relay` (`internal/remote/connectrelay.go`,
dialhome's `connect/ownturn.go`): a Cloudflare Realtime TURN key or a TURN server with a fixed account, used beside
the one the Connect server hands out. Why: that server's own line went down for half a day (2026-12-27), and with it the only
relay; and a relay shared by everyone is on one person's bill.

- **Only the computer being connected to has it.** An address opened on it is a public UDP address, which the other side
  sends to like any direct candidate, so phones need no setting, and the key goes neither to them nor to the Connect server.
  A phone whose network lets no UDP out reaches it through its own allocation on the Connect server's relay.
- Cloudflare over TCP only: a fake-ip proxy (Clash) swallows UDP to a host name but passes TCP, and ICE always prefers a
  relay reached by UDP, so a UDP address that half works would be picked and stall.
- **The phone picks the faster of the two** (dialhome's `connect/chooserelay.go`): only the dialing side sees the whole
  way. The computer used to pick by its own speed to each, which says nothing about the phone's half; ICE goes by latency,
  which says nothing either (2026-12-29: the near relay, 88 ms, carried 50 KB/s, Cloudflare, 181 ms, 5 MB/s). The computer
  offers candidates on both; once up, the phone downloads up to 384 KB over each and moves the session to the faster
  (ICE renomination, so no stream is cut). Not measured: direct sessions, and the other one when the first already gives
  2 MB/s. The winner is kept for 30 minutes or until the network changes. An App from before this gets the person's own
  relay only, and the public one too in the relay-only attempt.
- **Which relay it is** is said by the computer with each relay candidate (`via`): pion doesn't know, so it is read from
  the TURN server's answer (`relayNet`). It reaches the page as the `connectPath` of the shell's `route` message
  (`relay:cloudflare`, `relay:turn`, `relay:server`), and the phone's connection label shows it.
- The key makes 24 h credentials, renewed in the background at half of that, so making a session never waits for it.
- Saving tries it for real: an allocation, then a packet to the relay address from an ordinary UDP socket. That packet
  missing is only a warning: the usual cause is closed relay ports on one's own server, but this computer's own UDP may
  be what is blocked.
- It doesn't help when the Connect server itself can't be reached: the two devices can't find each other then.
- The settings list the routes with a switch on the person's own, not one line with "Change": that read as only the named
  one being used (user report), while both are and the phone picks.
- Kept in `connect/turn.json` (0600), one per kind; choosing the public relay only stops using them, as a Cloudflare
  token is shown once and can't be read back. Deleting one is its own step. An empty secret on saving means the stored one only for the same key / server and
  user, so a stored password can't be sent to another address.

## Pairing: a PAKE through the mailbox

The person asked for the connector never to see the code in plain text. A hash of an 8-digit code would not do: 10⁸
guesses are seconds. So the code is the password of a **CPace** exchange (`filippo.io/cpace`, ristretto255):

1. On the host: "Show a pairing code" (`POST /api/connect/code`, `gerdr connect code`): 8 digits, 5 minutes,
   one exchange, voided when the dialog closes.
2. On the console: pick the host from the account's list, type the code (`POST /api/connect/pair`,
   `gerdr connect pair <name> <code>`). CPace runs with context (console id, host id, `gerdr-connect-pair/1`).
3. The host answers with its CPace message and a box sealed with the resulting key (HKDF → AES-GCM): an ordinary peer
   invite (`gerdr://-/?peer=<peer code>&fp=<pinned cert>&connect=<host device>&…`, `PeerInvite.String`).
4. The console opens the box (a wrong code fails here: "Wrong pairing code"), then pairs exactly as with a pasted
   invite (`peer.Manager.Add`), reaching the host through Connect to redeem the peer code.

Each exchange counts as a guess on the host (it can't tell a right one from a wrong one; only the console can open the
box), so an attacker in the middle gets one online guess in 10⁸ per code shown, and nothing to work on offline. The
peer code inside is minted with that exchange and works once.

One exchange per code (5 until 2026-12-24) means a typo, or an answer lost on the way, needs a new code. The dialog
polls `codeExpires` in `GET /api/connect` and, once the code is gone, says so with a "New code" button. It never mints
the next one by itself: that would give an attacker guesses for as long as the dialog is open.

### Six digits, for now

Codes were 6 digits, 5 tries each, until 2026-12-24. 5 guesses in 10⁶ is nothing for one person, but a broken-into control plane could
try everyone who pairs, and a hit is a whole computer, so they became 8 digits and one try (the person's call). Until the older versions
are gone, both lengths work:

- **Typing**: every new version takes 8 or 6 digits, so it pairs with a computer that still shows 6.
- **Showing**: 8 by default. An older device can't type 8, so the dialog has a "Use a 6-digit code" link
  (`gerdr connect code --legacy`, `POST /api/connect/code?legacy=1`). The person picks it: this side can't tell the
  other's version, and accepting a short form of the 8-digit code would bring the old odds back for everyone.

To drop 6: remove `LegacyCodeLen` and what refers to it (`connectpair.go`, `CloudPairCode`, `connectapi.go`,
`ConnectSettings.tsx` and its two texts, `--legacy`), the `6` checks in `ConnectScreen.kt` and
`ConnectViewController.swift`, and the notes in docs/guide/remote*.md and the gerdr skill.

## Addresses and routing on the console

- A host reached through Connect has `connect:<device>` among its `Addrs`, after the direct ones and before a dialhome
  relay entry. It is tried like a relay entry (`dialPinnedVia`), tracked as relayed, and `directAgain` moves the host
  to a direct address when one answers, as before.
- Invites carry `connect=<device>` whenever the host is signed in, so even a pasted invite gets the Connect route.
- `/api/remote/peer-addrs` answers `connect` too; `refreshAddrs` adds or drops the entry as the host signs in or out.
- Hosts list: `Info.Connect` ("Via Connect" tag).

## Sign-in

`gerdr connect login` / Settings → Remote access → Gerdr Connect → Sign in with Google. The backend listens on a
loopback port, the browser goes through Google on the control plane (`/connect/login` → Google → `/connect/callback`),
which redirects to the loopback port with a one-time code; the backend registers its public key with that code and the
PKCE verifier only it holds. The identity is in `<GERDR_DIR>/remote/connect/` (`connect.json`, `connect.key`, 0600).
Signing out keeps the key (signing in again keeps the device id, so pairings with it stay valid); `--remove` also
deletes the device from the account. The server: `config.ConnectServer()` (default `https://connect.gerdr.dev`,
`GERDR_CONNECT_SERVER`, `--server`).

All of `/api/connect` is local only (`localOnlyPath`): a remote device signing the computer in or out, or minting its
code, would take the person's decision from them. `gerdr connect` isn't in `SafeGerdrCLI` for the same reason.

## Phones

The Android and iOS Apps are Connect devices of their own (kind `app`), built from the same Go code: `mobile/gconnect`,
bound by gomobile into `android/app/libs/gconnect.aar` (`make gconnect-android`) and
`ios/Frameworks/Gconnect.xcframework` (`make gconnect-ios`); neither is in git, `make apk` / `make ios` build them.

- **Signing in**: the App's "Add server" → "Connect with Gerdr Connect". The same loopback flow as a computer's, the
  browser being a Custom Tab (Android) or an ASWebAuthenticationSession (iOS; ephemeral, so no "wants to sign in"
  prompt and no other Google account's cookies): Google refuses WebViews. The loopback port belongs to the Go node,
  so nothing comes back through a URL scheme; the App waits on `LoginWait`, then closes the tab / session itself.
- **Pairing**: the same PAKE (`internal/connectpair`, shared so both ends run the same bytes). When the device asking
  is an `app`, the host's box holds its **phone pairing link** instead of a peer invite:
  `AppLink` (`gerdr://…?pair=<code>&fp=…&host=…&connect=<host device>`), the code minted by `Auth.MintCodeFor(0)`,
  exactly what its QR code would hold. From there the App takes it like a scanned QR: a pinned server
  (MULTIHOST.md "Phones without a domain") whose pin also names its Connect device.
- **Routing**: the in-App proxy (LanRoute on both) gets one more target for such a server: a probed direct address,
  then **Connect**, then the dialhome relay, then unprobed direct addresses. Connect is a local port of the node's
  (`Forward`) carrying each connection byte for byte through the session; the WebView's TLS, pinned to the
  computer's certificate, goes end to end. A local port always accepts, so the proxy first calls `Reach` (up to
  40 s: control plane, signalling, ICE) and moves on to the relay when that fails.
- **Direct first**: a computer signed in to Connect opens its peer port for the phones paired with it (at pairing and
  at start-up, even with remote access on), and `/api/remote/lan` hands a pinned App the peer port's LAN addresses
  plus the computer's global IPv6 ones (`AppPeerAddrs`). The App probes them against the pin, so at home (or over
  IPv6 when the router lets it in) it goes straight there and Connect is only the way when none answers.
- **The label**: Connect tunnels are counted apart (`connect`, `connectPath` in the shell's `route` message), so the
  settings say whether Connect itself went direct or through TURN, and which one, instead of calling every Connect tunnel
  a relay. The session can change relay with no tunnel opened or closed: the node's `PathListener` tells the shell.
- **No WebKit proxy** (iOS before 17, the Simulator): the WebView opens the forward port itself,
  `https://127.0.0.1:<port>`, and `ForwardAt` takes the same port every launch (saved per device) so the origin, and
  with it the sign-in cookie, stays.
- The node is started lazily (when a pin names a Connect device, or the Connect screen opens); its identity is in the
  App's private files (`files/connect`, `Application Support/connect`).
- gomobile needs `-ldflags=-checklinkname=0`: pion lists interfaces on Android through `wlynxg/anet`, which reaches
  into `net` by linkname. The release APK keeps arm64-v8a / armeabi-v7a and stores the `.so` compressed
  (`useLegacyPackaging`), ~+9 MB; the iOS slice is ~13 MB before App Store thinning.
- Testing without Google: a fake control plane (`connecttest` for Go tests, `TestPhoneThroughConnect`; for an emulator,
  `connect.Server` with a fake OAuth endpoint, browser-facing addresses 10.0.2.2 / 127.0.0.1). Debug builds take
  another control plane: Android `files/connect-server`, iOS `-connectServer <url>`; iOS also `-connectAuto <code>`
  (sign in and pair with the first computer online, the Simulator having no way to tap).

Measured 2026-12-07 on the Android emulator (API 36) and the iOS 26.3 Simulator against such a control plane: sign in →
pair → Gerdr's UI through Connect → still connected (and signed in) after the App was killed and opened again.

**The iPhone App's notifications** (off for now: todo/ios-push.md) go through the same address (`POST /connect/push`),
and that is all they share: it is another process there, a computer that never signed in to Connect uses it too, and the
notice is sealed for the phone. IOS.md "Notifications".

## Measured (2026-12-07, connect.gerdr.dev on the dialhome VPS)

Real Google sign-in; this Mac (Clash TUN on) controlling a home Mac on another ISP: paired in 4 s, path `direct`,
`gerdr host exec` round trip 60-80 ms, 20 MB `gerdr host cp` in 2.1 s. Through TURN (before the public STUN was added)
it also worked, 0.24 s per exec.

## Not done

- Browsers (the person's call: browsers keep the SNI pass-through path, never a page served by the control plane).
- Phones on a real network: only tested on an emulator / the Simulator so far; the iOS App's WebKit-proxy path
  (iOS 17+, a real iPhone) has not run against Connect yet, only WebKit on macOS with the same code (IOS.md "Pinned
  servers").
- A headless sign-in (OAuth device flow) for a computer without a browser.
- No renomination: a session that came up on TURN stays there until it is re-made (idle timeout or a network change).
