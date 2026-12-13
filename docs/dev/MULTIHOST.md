# Several computers from one Gerdr (hosts)

Goal: the Gerdr you sit in front of (the **console**) shows and drives the sessions of your other computers
(**hosts**: a Mac mini, a server) next to its own, in the same workspaces and tabs, and its agents can message
theirs. Decided with the user (2026-11-03): **star topology, one-way trust** — the console controls hosts, a host
can't control the console or other hosts.

## The model: a host is a property of a session, not a project

A session is *host + directory + agent*. Projects stay what they are (an isolated set of workspaces); a workspace can
hold a local Claude tab next to a Codex tab on the Mac mini. Isolating hosts into projects was rejected: agents on
different hosts must be able to talk to each other, and projects exist to stop exactly that.

Every Gerdr stays autonomous: the agent runs on its host, its log, its files and its Claude / Codex transcripts stay
there. The console moves nothing; it is a window plus a router.

## Federation lives in the console's backend

```
 UI (browser / App) ──/api, /ws──▶ console gerdr ──https + device cookie──▶ host gerdr (its remote port)
 agent on console ──gerdr session──┘        │  merges host sessions into its list as "<host>:<id>"
                                           └─ routes ops on "<host>:…" to that host, rewrites ids both ways
```

Why the backend and not the browser talking to each host directly:

- The console's agents only know the console's Gerdr (`GERDR_DIR`, token). Routing in the backend makes
  `gerdr session list / send / new` reach other hosts with no new CLI concept.
- One origin for the UI: no cross-origin cookies, no second pairing per browser / phone. The phone that reaches the
  console reaches every host through it.
- The UI keeps treating a session id as an opaque string. It only learns `host` on the summary for the badge and the
  new-session picker.

### Session ids

A host session shows up on the console as `<hostID>:<id>` (`internal/peer.Join` / `Split`). Gerdr's own ids are
UUIDs and host ids are `[a-z0-9-]`, so `:` can't occur in either; it is allowed in a URL path, so
`/api/sessions/{id}/send` routes unchanged. It was `~` at first: an unquoted `~` makes a shell command count as unsafe
(`sysenv.SafeGerdrCLI`, it is tilde expansion), so every `gerdr session send mini~…` an agent ran waited for a person's
click, which made agents on two computers unable to work together. `:` means nothing to a shell. Ids inside payloads are rewritten in both directions: the summary's `id`, `reportTo`, `cleared[].id`;
events carry blob URLs (`/api/blobs/<hash>`), rewritten to `/h/<hostID>/api/blobs/<hash>` (served through the proxy).

### What crosses

| | console → host | host → console |
|---|---|---|
| session list | — | each `/api/hello` / `GET /api/sessions` merges every reachable host's list |
| session ops (`/api/sessions/{id}/…`) | proxied when the id has a host prefix | response ids rewritten |
| `/ws` | `watch` ids split by prefix; per local connection one upstream `/ws` per host | `session`, `events`, `session_removed`, `draft`, `close` rewritten and merged; everything else (layout, config, add-ons, unread, `open`) dropped: those belong to the host's own screen |
| create | `POST /api/sessions` with `host` | the new id comes back prefixed |
| files | `/h/<hostID>/api/fs/*`, `/h/<hostID>/api/blobs/*` | — |

The layout, unread set, config and drafts' storage stay the console's. A host's own UI keeps working on its own: it
just doesn't see the console's layout.

## Trust and credentials

The console authenticates to a host with a device cookie, like a paired phone, on the host's **peer port** (below;
before 2026-12 only on its remote port, which still works). The rules of docs/dev/REMOTE.md hold: the token is never
accepted remotely, pairing codes are only minted on the host itself.

### The peer port (pinned hosts)

Reaching a host through its remote port meant every host needed remote access: a domain (or a Tailscale name), a
certificate browsers trust, DNS credentials. All of that exists for browsers (passkeys need a secure context on a real
name); a console is a Gerdr backend, and nobody opens a host's address in a browser. So each host can serve consoles
on a port of its own (`internal/remote/peerport.go`, `config.Remote.PeerPort`, default 7877, `GERDR_PEER_PORT`):

- **A self-signed certificate** (`<GERDR_DIR>/remote/peer/`, ten years). The invite carries its SHA-256 fingerprint,
  and the console accepts only that certificate (`peer/pin.go` `dialPinned`). The fingerprint came from a person at
  the host, with the code, so the pin is as trustworthy as the code; nothing else about the certificate matters.
- **The invite** is one line: `gerdr://<addr>/?peer=<code>&fp=<fingerprint>&also=<addr>…&name=<computer>`. Addresses
  are every local network and tailnet address the host has (`lan.Origins`), plus `GERDR_PEER_ADDRS` (frp, a port
  forward). The console stores them all (`Host.Pin`, `Host.Addrs`) and tries them in turn, the last one that worked
  first: a DHCP change or leaving home for the tailnet doesn't need pairing again while one still answers.
- **Away from home**: a host with remote access also puts its remote address in the invite (`&remote=`), and h.URL
  is that address. The console tries the pinned addresses first, and when none answers (another network, no
  Tailscale) dials the remote address as before, through the relay with its real certificate; the same peer device
  credential works on both ports. After a miss it goes straight to the relay for a minute (`pinDownFor`): private
  addresses of another network cost seconds each to time out. Back home, nothing would move it off the relay:
  net/http pools connections by host name and polling keeps the relay one alive. So relayed connections are kept
  per host name (`track`, as `*tls.Conn`: net/http only speaks HTTP/2 on that type, a wrapper silently broke it) and
  every 30 s `directAgain` probes the pinned addresses of a host that has some; when one answers they are closed and
  the next request dials direct. Measured on the first move: still on the relay at 1.7 MB/s after pairing.
- **h.URL** is otherwise a made-up name (`<fp prefix>.peer.gerdr.invalid`). Either way the transport's
  `DialTLSContext` (`dialTLS` → `dialHost`) recognises it and dials the addresses; requests, the `/h/` proxy and the
  upstream /ws keep using h.URL unchanged.
- **Only peer devices** (`server.peerGuard`, `auth.FromPeerPort`, which implies `FromRemote`): no Host check (there is
  no name, and no browser holds a peer credential to rebind), no pairing page, no passkeys; a phone's code or device
  is refused; local-only routes stay local. Redeeming a peer code is the one thing open without a credential.
- **Open to any network** like direct access (no `lanOnly`): the device credential is the gate, TLS to the pinned
  certificate keeps it from being read. Off until needed: it starts when a peer invite is minted, and at start-up
  while any peer device exists, or, with remote access off, any device at all: a phone paired through the App's
  pinned link is an ordinary device, and the peer port is its only way in (before 2026-12-13 it stayed locked out
  after a restart until another pairing code was minted).
- **Moving a host to it**: pairing again replaces the entry with the same address, pin, or computer name (the remote
  name's first label counts), keeping its id, so `<id>:<session>` ids and open tabs stay valid. The old device stays
  in the host's list until removed there.
- Not for the browser: "open in the system browser" on a pinned host's file can't work (no trusted name).
- CLI: `gerdr host invite` (on the host), `gerdr host add <invite>`, `gerdr host remove <id>`.

### Nearby computers (typing the code instead of carrying the invite)

Carrying an invite string from one computer to another needs a shared clipboard or a chat. On one local network the
console can find the host itself (`remote/discover.go`, `peer/discover.go`, `GET /api/hosts/nearby`, `gerdr host
nearby`): it broadcasts `gerdr-discover/1` over UDP to the peer port's number on every private network it is on, and a
host answers with its name, port, certificate fingerprint and remote address, **only while a typeable peer code is
live** (from a person opening the invite dialog until it is closed, which drops the code, or its 5 minutes pass)
and only to a local address. The rest of the time it is silent.

The answer is unauthenticated: anyone on the network could answer with their own certificate. So the console never
sends the typed code. It sends a nonce and `HMAC(PBKDF2(code, "gerdr-peer-proof:" + fp), nonce)` (`auth.PeerProof`)
over TLS pinned to that fp; the host checks it with its own fp (`RedeemPeerProof`, keys computed when the code is
minted, `MintPeerCodeFor`). A look-alike gets a proof bound to its own certificate, which the real host refuses, and
can't recover the 40-bit code from it within its 5 minutes (300k PBKDF2 rounds per guess). Wrong proofs count against
the pairing gate like wrong codes. Discovery is LAN only (broadcast doesn't cross a tailnet). Where the broadcast doesn't get through (client
isolation, guest Wi-Fi) but connections do, the person types the one line the invite dialog shows, "<address> <code>", into the same box the copied
gerdr:// link goes (`peer.SplitTyped` → `peer.AddByAddress`; `POST /api/hosts {invite}` or `{address, code}`;
`gerdr host add '<addr> <code>'` or `gerdr host add <addr> --code`). The pairing answer carries the host's name, since
that line has none: the certificate is read off
that address unverified and the code is proved bound to it, the same protection as discovery's unauthenticated
answer.

### Through a relay, without a domain

A host on no network the console shares, without Tailscale, can still be reached without a domain: remote access
needs one only for browsers (DNS to find the relay, a certificate they trust). dialhome routes each connection by the
name in its TLS handshake and forwards the bytes untouched; it never resolves that name. So the host registers any
name with a relay (an invite code from the relay's admin made for that name; `remote/peerrelay.go`, Settings →
"Join a relay", `gerdr host relay <url> <name> <invite>`; remote.json `peerRelayURL` / `peerRelayHost`, and
`peerRelayAddr` when the relay's TLS port isn't `<relay host>:443`: the form's "Relay not taking TLS on port 443?",
`gerdr host relay … --addr host:port`), with its own identity key (`remote/peer/relay`,
apart from remote access's). The tunnel's connections get the peer port's TLS and handler, so the same pinned
certificate and peer-only rules hold.

Invites and discovery answers then carry `relay=<host:port>&sni=<name>`; the console keeps it as the last address,
`<name>@<host:port>` (`pin.go` `relayEntry`): dialled at the relay with that SNI, checked against the same pin, tried
only after the direct addresses (which then get 2 s each). Connections that went through it are tracked like relayed
ones (`track`), so `directAgain` moves the host back to a direct address when one answers. The proxy in front of the
relay (Traefik's HostSNI rules) must let the name through; a wildcard such as `*.h.example.com` covers every host.

### Phones without a domain (the App on the peer port)

The same peer port also serves the phone App, so a phone needs no domain, no certificate and no remote access either
(decided 2026-12-04; the WebView check that made it possible: Android WebView and WKWebView both treat a page as a
secure context, with Secure cookies, crypto.subtle, fetch and wss working, once the App accepts the self-signed
certificate by its fingerprint). Browsers keep the domain path: they can't pin a certificate, and passkeys need a real
name.

- **Server**: on the peer port `remoteGuard` runs as on the relay path (pairing page, `/?pair=`, device cookies, App
  key re-verification, local-only routes) minus two checks: remote access being on, and the Host whitelist. A browser
  can't get through TLS to a certificate it doesn't trust, so it can't be DNS-rebound onto this port; the App and
  consoles pin it. A phone's pairing code pairs here like on the relay path.
- **The link / QR** (`POST /api/remote/pair-code`, `url` / `qr`), only when remote access is off. With a domain the
  App gets the domain's link (`appUrl` = `url`): it reaches the computer from anywhere through it and goes over the
  LAN at home by itself, while a peer port link only works where its addresses do (a phone on mobile data couldn't
  connect to a computer with a domain but no relay, measured). `lanOnly`: no relay, no tailnet address, so the dialog
  warns the code only works on this network. The link: `gerdr://<addr>/?pair=<code>&fp=<fingerprint>&host=<name>&also=<addr>…&relay=<host:port>&name=<computer>`
  (`remote.PeerInvite.AppLink`). `<addr>` is `-` when the computer has no address of its own, only a relay.
- **The origin** is `https://<host>/` where host is the name in the link (`AppHost`): the relay name when the computer
  joined a relay (the relay routes by it), else `<fp prefix>.gerdr.invalid`. The App's WebView loads that origin, its
  in-App CONNECT proxy (LanRoute) takes CONNECTs to `<host>:443` and dials one of the candidates: the peer port's
  direct addresses first (probed in parallel with TLS **checked against the pin**, not a name), else the relay address
  (TCP to it; the WebView's own TLS sends SNI = host, which is what the relay routes by). The WebView's TLS error for
  that host is accepted only when the leaf's fingerprint equals the pin (`onReceivedSslError` / WKWebView's
  `didReceive challenge`), never otherwise. Cookies and storage belong to that one origin wherever the phone is.
- **Candidates** come from the page as before (`GET /api/remote/lan`): on the peer port it answers the peer port's
  addresses (`https://ip:7877`), `pinned: true` and `relay`.
- Fingerprint format: base32 (RFC 4648, no padding, lower case) of SHA-256 over the leaf certificate's DER, 52
  characters; same as consoles (`remote.PeerFingerprint`).
- iOS before 17 has no WebKit proxy: there the App opens `https://<first direct addr>/` itself (pin still checked), and
  a changed address means signing in again.
- Adding a relay later changes the host name: phones paired before must scan again.

### Staying direct when addresses change (as the Android App does)

Three rules taken from the App's LAN route (docs/dev/ANDROID.md "局域网直连"), measured there first:

- **Addresses are asked for, not remembered**: every 30 s the console asks each reachable pinned host for its peer
  port's addresses right now (`GET /api/remote/peer-addrs`, worked out each time like the App's `/api/remote/lan`,
  over whatever route it has: direct, relay entry or remote address) and keeps them (`refreshAddrs`); relay entries
  stay last. The answer carries the host's relay too (`relay`, `sni`), so a host that joins a relay after pairing is
  reached through it without pairing again. Without it a DHCP lease change left the console on the relay for good.
- **Probes run in parallel**: every direct address at once, first through wins; a relay entry joins after 1.5 s or
  when all direct ones failed (`dialPinnedVia`). One by one, each address that can't answer cost its whole timeout.
- **A network change drops everything**: the console's own addresses are checked every 5 s (`watch`); on a change
  every pinned host's connections are closed (direct ones are tracked too, `trackDirect`: the LAN just left would
  otherwise hold requests until TCP gives up), what worked is forgotten, and addresses / direct routes are looked at
  again at once.

- Pairing: on the host, Settings → Remote access → "Let another Gerdr control this computer" mints a code marked
  *peer* (`POST /api/remote/pair-code` with `peer: true`, local port only) and shows it as one string, the peer port
  invite `gerdr://…` (below; `https://<host>/?peer=<code>` is still accepted). On the console, Settings → Remote access → "Computers this one controls": paste it.
  The console redeems it at `POST /api/remote/pair` with `peer: true` and stores the device token it gets back.
- A peer device is **not temporary** and is **exempt from the passkey re-check** (`reauthNeeded`): a machine can't
  touch Face ID, and a link that drops every day is useless. That is why only a peer code makes one: the code is the
  proof that a person at the host agreed, same as the local "approve App login".
- Where the token lives: `<GERDR_DIR>/peers.json` (0600). **Any agent on the console can read it and so run commands
  on every host.** This can't be engineered away (agents run as the same user); it is stated in the Hosts settings
  page. It is also why trust is one-way: a host never holds a credential for the console, so a prompt-injected agent
  on a host can't climb back.
- Revoking: the host's device list shows the console as a device (label "Gerdr · <console name>"); removing it cuts
  the link. Removing a host on the console deletes the token locally.

## Phases

1. **Link + view** (done): `internal/peer` (store, client, upstream ws), peer pairing, merged session list,
   proxied session ops and ws, `/h/<host>/…` proxy, UI: host badge on tabs / rows, host picker in New Session with a
   remote directory browser, Settings → Remote access → "Computers this one controls".
2. **Agents across hosts** (done), see "Agents and reports across computers" below.
3. **Files** (done), see "Files" below.
4. **Moving conversations, artifact folders, the remote screen** (done), see the three sections below.

## Agents and reports across computers

`gerdr session …` on the console already sees host sessions (they are in `/api/hello`); what needed care:

- `gerdr host list` lists the paired computers; `new --host <id>` starts one there. Its `--cwd` is resolved on that
  computer (`~` = its home, asked with `/api/fs/dirs?host=`), never with this one's working directory. The skill says
  to quote `'~/…'`: unquoted, the agent's shell expands it to *this* home (and an unquoted `~` makes the command need
  approval, `sysenv.SafeGerdrCLI`).
- `open` / `close` / `meta` on a host session are answered by the console (`hosts.go` `hostOpen` / `hostClose` /
  `hostMeta`), not proxied: the screen a person looks at is the console's, and so is a report target that isn't on the
  host. Closing also shuts the agent down over there (`/shutdown`), like closing a pane.
- **Who sent it** (`from`): a message from a console session to a host session carries `from: "console:<id>"`
  (`peer.RewriteBody`); the host stores it as is, and `peer.RewriteEvents` strips the mark when the event comes back,
  so "from session X" still points at X here. Dropping it instead would make the host's hub take the message for a
  person's (`Summary.ByPerson`: no `from`), and then that turn would never be reported. Senders on the host itself
  get the host prefix the same way.
- **Report targets**: a host session reporting to a session on the same host is the host's own (`Record.ReportTo`,
  its reporter). One reporting to a console session, or to another host's, can't be stored there (the host can reach
  nothing but itself), so the console keeps it in `<GERDR_DIR>/peer-reports.json` (`peer.Manager.ReportTo`), shows it
  on the summary, and setting one clears the other. The console's reporter (`report.go`) subscribes to every host
  (`peer.Manager.Subscribe`, one upstream per host, following Add / Remove, running with no window open), reads a
  worker on another computer through `source` (summary + events over HTTP) and delivers to a target there through
  `peer.Manager.Send`. A console session may report to a host session too: `Hub.Elsewhere` lets the hub accept a
  target it doesn't hold and keep walking for loops through it.

## Files

- `@gerdr/chat` got one general hook, `ChatHost.forSession(sessionId)`: overrides of any host member for one
  session. ChatView provides the merged host (`SessionHost`) to everything below it, and the package's code outside
  React that handles a session's files uses `hostFor(sessionId)` (media URLs, path links, bare-file-name checks keyed
  by session as well as cwd, the lightbox's "open in viewer", transcript video links). gerdr's `forSession` points a
  host session's `fileURL` / `fileStat` / `fileExists` / `openPath` / `upload` at that computer and removes
  `localPath` / `openNative` (a file picked here has no path there; attachments get uploaded to it). **This changed
  the package: other apps get it with the next npm publish** (nothing for them changes unless they give `forSession`).
- The viewer and file panes carry the host (`FileStat.host`, `PaneLeaf.file.host`, `?host=` / `/h/<host>/` URLs).
  "Open in the system browser" uses a `/f/` link issued by that computer and opened at its own address: the console
  can't serve a cookie-less link for another machine.
- The proxy passes file contents through untouched in both directions (`/api/fs/upload`, `/api/fs/raw`, `/f/`):
  an uploaded or viewed `.json` file is not an API payload to rewrite. Uploads stream; the peer client has no overall
  timeout (a proxied video plays as long as it plays), each request carries its own context.
- Agents: `gerdr session send <session> "…" --file <path>` (repeatable) attaches files as resource links; for a
  session on another computer each is uploaded there first (that computer's `<GERDR_DIR>/uploads/`) and the link is
  the path there. `gerdr session fetch <session> <path> [dest]` copies a file from the computer a session runs on to
  here (relative to that session's directory). Folders aren't taken: pack them first, or use an artifact folder.
- **What an agent may run without asking** (`sysenv.SafeGerdrCLI`): `session send --file` is auto-approved (it only
  reads, and sends to the user's own computer); `session fetch` and `gerdr folder` are not. Gerdr's process does the
  writing, not the agent: auto-approved, they would let a read-only sandboxed agent (codex `read-only`) write anywhere.

## Terminals and imports on another computer

- A terminal there is created through `POST /api/terms` with `host` (`termOnHost`); its id comes back as
  `<host>:<id>`, so info, input, kill and its WebSocket (`/api/terms/<host>:<id>/ws`, the proxy's WebSocket
  pass-through) route there like a session's. The UI picks the computer from what the terminal opens next to (a host
  session, a host terminal) or from New Session's computer row, and a gone terminal reopens on the same one.
- "Import Claude Code conversations" lists and imports the agent's records on that computer (`?host=`, then
  `createOnHost` with `import`): they are only on that computer's disk.

## Running commands there (`gerdr host exec`, `gerdr pane send / read`)

Before this an agent on the console had no CLI door to a host's shell: it started (or messaged) an agent there and
waited a turn per command, or found the `!command` route of a host session and wrote into that conversation's log.

- `POST /api/exec` (`internal/server/execapi.go`, `hub.RunCommand`) runs one command line, same shell as `!command`
  (login shell, own process group, no stdin unless given), and answers with the output (first and last 512 KB),
  exit code, `timedOut`. The request context is the command's: Ctrl-C on the CLI closes the connection, the proxied
  request is cancelled, the host kills the group. The CLI reaches a host's through the `?host=` route; the proxy
  passes the answer untouched like a file (`isFile`), so output that happens to contain `/api/blobs/…` isn't
  rewritten as a URL. It is local-or-paired only like every `/api/` route, and gives a paired console nothing new:
  it could already open a terminal there and type.
- `gerdr pane read / send` on a terminal pane whose term id is `<host>:<id>` asks that host
  (`GET /api/terms/{id}/text`, `POST /api/terms/{id}/input`), with a 15s limit because the layout lock is held meanwhile.
- `--stdin` is the raw request body (`POST /api/exec?stdin=1&command=…&cwd=…&timeout=…`), streamed, any size, and the
  answer says how many bytes arrived and their sha256 (`ExecResult.Stdin`, all of the body, also what the command
  didn't read); the CLI compares and exits 75 on a mismatch. It was a JSON string: invalid UTF-8 in a binary became
  U+FFFD, a NUL six bytes of `\u0000`, so a 45 MB Mach-O blew past the 64 MB body limit and failed mid-escape after a
  48 s upload; and the CLI cut stdin at 32 MB without a word, the command exiting 0 on the first part. JSON stdin
  (text) still works for other callers.
- `exec` and `pane send` are not in `sysenv.SafeGerdrCLI`: they run anything, so they ask like any shell command.
- No `gerdr term new`: a terminal an agent opens and no pane shows is a process nobody sees or stops. Long-running
  things go in a terminal the user opened (and can watch); one-offs go through `exec`.

## Copying files there and back (`gerdr host cp`)

`cmd/gerdr/cp.go`. scp's shape: `gerdr host cp <src>... <host>:<path>` or `gerdr host cp <host>:<path>... <dest>`, files and
folders, before it an agent piped one file at a time through `exec --stdin` or borrowed a conversation
(`session send --file` wakes the agent there and leaves the file in its uploads; `session fetch` needs a session).

- No new routes: the artifact folders' (`GET /api/fs/tree`, `PUT /api/fs/file`) plus `/api/fs/stat?hash=1` and
  `/api/fs/raw`, all through `?host=`. Two parameters were added: `tree?all=1` (every file, no built-in ignores or
  `.gerdrignore`, only `*.part` / `.gerdr-tmp-*` / the folder manifest skipped; `exclude=` repeatable; the answer echoes
  `all` so the CLI can tell an older Gerdr filtered it) and `file?mode=` (octal permission bits, so a copied program
  stays runnable; echoed back). Tree and stat entries carry `mode`.
- Checked: a push hashes what it reads and compares with the sha256 `PUT /api/fs/file` computed over what it received;
  a pull hashes what it writes against the sha256 from tree / stat. A mismatch is retried once, then reported in
  `failed` (exit 1). A pull writes `<name>.part` and renames.
- Where things land is chosen so re-running the same command gives the same result (an interrupted copy is resumed by
  running it again; files whose sha256 already matches are skipped): a destination ending in `/` (or `.`, `~`, several
  sources) means *into*; a file onto an existing folder goes into it; a folder source **is** the destination, never
  nested under it as `cp -r` does the second time.
- Never deletes on the receiving side; not two-way (that's `gerdr folder`). Not auto-approved (it writes anywhere).
- Against an older Gerdr there: works, but the executable bit is dropped and a pulled folder misses `.git` /
  `node_modules` / ignored files; the CLI says so on stderr.

## Moving a conversation

`POST /api/sessions` with `continueFrom` on one computer and `host` naming another (`""` = this one): pane menu →
"Continue on another computer…" (`MoveSessionDialog.tsx`). Neither hub can read the other's log, so the console
(`server/hostmove.go`) reads the source's record and events as its own computer has them (ids and URLs not
rewritten), copies every image they show to the target (blobs are named by their sha256, so a copied one keeps its
`/api/blobs/<hash>` URL), and creates the session there with `hub.CreateOptions.History`: the agent switch's handoff
with the source given instead of looked up, so the next message carries the conversation to the agent like a switch
does. Same agent by default (it's a move); `from` on the copied events is cleared (those senders are on the other
computer). The source stays, and a running one is refused, as with a switch.

## Artifact folders

`internal/folder`, `cmd/gerdr/folder.go`, `server/folderapi.go`. The idea is shuttle's (a folder is the unit, sync on
demand, conflicts by content version, both kept), shaped by one-way trust: there is no server in the middle, so a
folder here is **paired** with one folder on a host, and only the console runs the commands (the host can't reach back).

- `.gerdr-folder.json` in the folder here: the peer (`host`, absolute path there), each file's sha256 at the last sync
  (the base), and which files are conflict copies. Every computer serves `GET /api/fs/tree` (files with size, mtime,
  sha256; hashes cached by path + size + mtime) and `PUT /api/fs/file?ifMatch=` (write only if it still has the sha256
  the caller planned on; `none` = must not exist; 412 with the current one otherwise; tmp file + rename).
- `pull` / `push` compare the sending side with the receiving side against the base (`folder.Plan`): changed on the
  sender only → copied; on both → the sender's version lands next to the receiver's as `name (<computer>).ext` and the
  base stays, so it keeps being reported until a person settles it; deleted on one side → reported, never deleted on
  the other. The copy a sync makes goes into the base and `copies`, so the next sync the other way neither brings it
  back nor calls it deleted.
- `.gerdrignore` (synced like any file): names or root-anchored paths (`/cache/`), globs; `.git`, `node_modules`,
  `.DS_Store`, partial downloads always skipped. Over 20000 files is refused (forgot to ignore a cache).
- No live sync, no history: an agent pulls before working and pushes after (the skill says so).

## Remote screen of another computer

Settings → Remote access → a computer → Screen opens the same dialog with `host` (`RemoteScreen.tsx`): status and
inputs go through `?host=`, and the stream (a WebSocket) through the proxy's WebSocket pass-through (`hostWSProxy`,
`peer.Pipe`: dialled first so a refusal is a real status; no permessage-deflate, the frames are JPEG). The switch and
macOS's grants are that computer's: the dialog says to do them there (the prompts would show on that screen).

## Not done / known gaps

- A /ws connection is linked to the hosts that existed when it opened; the UI reconnects when the set changes
  (`sync.ts` `gotHosts`).
- New Session lists this computer's agents; the host needs the same agent (claude / codex) installed.
- Report loops are refused at any length (`reportLoop`, wherever each step is kept), but only for targets set
  through this console: an agent on a host setting a same-host target with that host's own `gerdr` is checked by the
  host alone, which can't see the steps kept here.
- `gerdr pane read` (an agent reading the terminal next to it) only reads this computer's terminals.
- Tried end to end against a real host server over TLS (`hosts_test.go`; and by hand with a throwaway fake host + a
  console debug instance: pairing, sessions, the New Session picker, the CLI's hosts / list / fetch, a path and an
  image of a host session opening through `/h/`, `gerdr folder` pull / push with a conflict both ways). Not yet
  through a real relay and a second real machine, and the screen only with the host's /ws standing in for its stream.
- LAN direct between console and host (the Android App's trick, dial the LAN address with the host's name as SNI):
  only the relay address for now (`peer.Manager.Route` is where it would go).
- Android background notices (`/api/app/*`) only cover the console's own sessions.
- A host that is offline: its sessions are absent from the list (tabs showing them stay, waiting), not an error.
