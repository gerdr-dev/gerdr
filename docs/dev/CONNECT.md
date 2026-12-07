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
  So the console's dial timeout for a `connect:` address is 40 s.
- mDNS candidates are off: they hide host addresses behind `.local` names only resolvable on the same LAN.
- Hand devices public STUN servers besides the connector's (Cloudflare, Google): one network (the home Mac, 2026-12-07)
  got no answer from the connector's UDP at all, so it never learnt its public address and two hole-punchable NATs
  fell back to TURN over TCP. With a second STUN the same pair went direct. Also list them by IP where possible: a
  fake-ip proxy (Clash) resolves names to 198.18.x and swallows the STUN packets.
- The TURN server refuses to relay to loopback / private / link-local / CGNAT addresses: an open TURN is otherwise a
  way into the VPS's own network (cloud metadata included).

## Pairing: a PAKE through the mailbox

The person asked for the connector never to see the code in plain text. A hash of a 6-digit code would not do: 10⁶
guesses are milliseconds. So the code is the password of a **CPace** exchange (`filippo.io/cpace`, ristretto255):

1. On the host: "Show a pairing code" (`POST /api/connect/code`, `gerdr connect code`): 6 digits, 5 minutes,
   5 exchanges, voided when the dialog closes.
2. On the console: pick the host from the account's list, type the code (`POST /api/connect/pair`,
   `gerdr connect pair <name> <code>`). CPace runs with context (console id, host id, `gerdr-connect-pair/1`).
3. The host answers with its CPace message and a box sealed with the resulting key (HKDF → AES-GCM): an ordinary peer
   invite (`gerdr://-/?peer=<peer code>&fp=<pinned cert>&connect=<host device>&…`, `PeerInvite.String`).
4. The console opens the box (a wrong code fails here: "Wrong pairing code"), then pairs exactly as with a pasted
   invite (`peer.Manager.Add`), reaching the host through Connect to redeem the peer code.

Each exchange counts as a guess on the host (it can't tell a right one from a wrong one; only the console can open the
box), so an attacker in the middle gets 5 online guesses in 10⁶ per code shown, and nothing to work on offline. The
peer code inside is minted once per pairing code and works once.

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

## Measured (2026-12-07, connect.gerdr.dev on the dialhome VPS)

Real Google sign-in; this Mac (Clash TUN on) controlling a home Mac on another ISP: paired in 4 s, path `direct`,
`gerdr host exec` round trip 60-80 ms, 20 MB `gerdr host cp` in 2.1 s. Through TURN (before the public STUN was added)
it also worked, 0.24 s per exec.

## Not done

- Phones (the Android / iOS Apps would need the Go library through gomobile, LanRoute dialling it) and browsers (the
  person's call: browsers keep the SNI pass-through path, never a page served by the control plane).
- A headless sign-in (OAuth device flow) for a computer without a browser.
- No renomination: a session that came up on TURN stays there until it is re-made (idle timeout or a network change).
