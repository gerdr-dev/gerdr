# The user's own Chrome: Gerdr's browser extension (`browser-extension/`, `internal/chromeext`, `gerdr browser`)

Status: first version (2026-11-17); submitted to the Chrome Web Store 2026-11-19 (id `hkooiloghnflaffpkfapfodomgkdpnff`).

Since 2026-11-18 `gerdr browser open` goes to the project's own browser by default (docs/dev/BROWSER-PANE.md, shown in
the Browser pane); the extension is `open --chrome` / `--profile`. Both are tabs of the same `chromeext.Bridge`.

Agents work in the Chrome the user uses every day, signed in as they already are, on the sites the user allowed.
Same design as Annulo's extension (annulo repo, `browser-extension/` and `docs/browser-extension.md`, which has the
reasons: why an extension and not `--remote-debugging-port`, why `debugger`, why native messaging), ported with the
same protocol, so the extension JS can stay one code base with two names. A first try borrowed Annulo's own extension
by taking Annulo's port while Annulo wasn't running; dropped because the two apps fought over the port, other Gerdr
users would need Annulo, and the protocol is Annulo's internal detail.

## How it connects

```
gerdr browser … (CLI) → /api/browser/* (internal/server/browserapi.go)
  → chromeext.Bridge in the Gerdr backend
  ← WebSocket GET /api/browser/ext, opened by the native host (Bearer token, no Origin)
  ← the gerdr program run by Chrome as native host "com.gerdr.browser" (stdio, chromeext.RunHost)
  ← the extension's service worker (chrome.runtime.connectNative)
  → chrome.debugger on windows the extension opened
```

- Native host: Chrome starts the program named in `NativeMessagingHosts/com.gerdr.browser.json` with the extension's
  origin as argv[1]; `main` sees that (`chromeext.IsHostInvocation`) and relays to the running Gerdr, found like the CLI
  finds it (`server.json` + `token` in the data dir), re-read before every reconnect (every 2 s while Gerdr is down).
- Registration (`registerBrowserHost`, cmd/gerdr/browserhost.go): every start writes the manifest for each installed
  Chromium browser (Windows: a file in the data dir + HKCU registry keys). Only the default data dir does it, so a
  `make dev` instance doesn't take the extension from the Gerdr in use. `GERDR_BROWSER_HOST=1` makes a dev instance
  take it: Chrome starts hosts with no environment of ours, so the manifest then points at `<data dir>/browser-host`,
  a launcher that sets `GERDR_DIR`. The next start of the normal Gerdr points it back.
- `ExtensionIDs` (bridge.go) is the manifest's `allowed_origins`. The development id `okkofibhcocmcnafoamflffmkgiphppc`
  is fixed by the `key` in `browser-extension/extension/manifest.json` (public key only; the private key was not kept,
  it is only needed to pack a .crx, which we don't). The Chrome Web Store build is `hkooiloghnflaffpkfapfodomgkdpnff`.
- Protocol: requests `{id, op, args}` → `{id, ok, result | error, code}`; ops `hello`, `grant` (the extension's Allow
  window, can take minutes), `cancel_grant`, `open`, `cdp` (`{tab, method, params}`), `close`, `release`, `focus`,
  `revoke`; events `hello`, `name`, `sites`, `active`, `cdp`, `closed`, `detached`, `blocked`.
- Gerdr keeps no windows across a restart (an update) or a lost connection, and a window's commands are bound to the
  connection that opened it. So the extension releases every window it still holds when it answers `hello` (detach,
  which also takes Chrome's "started debugging this browser" bar away), and the bridge marks a dead connection's windows
  gone. Before extension 0.3.8 such windows stayed attached, with the bar up, until Chrome restarted (2026-12-17).

## When a profile shows "Not connected"

Two places say why, both added after a profile dropped at 17:34 one day and never came back on its own while another
profile in the same Chrome reconnected fine (2026-11-25; the cause is still unknown, Chrome's own console was gone):

- The popup: under "Not connected" it shows what Chrome said when the last connection ended (`lastDrop` in the
  profile's `chrome.storage.local`: "Native host has exited.", "Specified native messaging host not found."…) and when.
  Opening the popup also reconnects there and then (the `status` message), instead of waiting for the 30 s alarm.
  "Connected" means Gerdr has spoken on the port (`linked`), not just that Chrome started a host.
- `<data dir>/logs/browser-host.log`: every host Chrome starts writes when it started (pid, extension id), each failed
  dial to Gerdr, connected, lost and why, and why it exited (Chrome closed the port, or Gerdr unreachable 5 times). No
  line at all after a drop means the extension never started a host again.

Testing the extension without touching the user's Chrome: Chrome 137+ ignores `--load-extension`; start a throwaway
Chrome with `--user-data-dir=/tmp/x --enable-unsafe-extension-debugging --remote-debugging-port=…` and call
`Extensions.loadUnpacked` over CDP. Copy `NativeMessagingHosts/com.gerdr.browser.json` into that user-data-dir or it
can't find the host (a custom user-data-dir looks there, not in Chrome's usual folder).

## Limits (in the extension, nothing on our side can widen them)

Only windows it opened; each site needs the user's Allow once per Chrome profile (`open` waits up to 10 minutes; the popup's "Allow this
site" button, 0.3.7, grants the current tab's site ahead of time with the same pattern as `sitePattern`);
a page leaving the allowed sites stops the window; only allow-listed DevTools domains (Page, Runtime, DOM, Input,
Emulation, Log, Inspector, CSS, Network, Accessibility, Overlay, DOMSnapshot, Performance), and never cookie / storage
/ interception / download commands. A tab the page itself opens (target=_blank) is not taken over.

## Surface

- `POST /api/browser/act {tab, action, args}` runs one action (`chromeext.Act`, actions.go); `open`, `close`,
  `GET /api/browser` (status) and the native host's `GET /api/browser/ext` are the rest (internal/server/browserapi.go).
- Several profiles: each can be named in the popup (stored in the profile's `chrome.storage.local`, sent in `hello`
  and a `name` event). `status` shows it and `open --profile` / the MCP `open`'s `profile` take a name (any case) or
  an id, so the user can say "use the Work Chrome". Only the user names a profile: an agent can't tell them apart.
- CLI: `gerdr browser status | open | close | snapshot | text | screenshot | click | hover | drag | type | key | fill |
  scroll | wait | goto | back | forward | reload | eval | console | network | body | upload | resize | dialog | cdp | copy-secret | trace`
  (cmd/gerdr/browsercmd.go); `gerdr browser mcp` serves the same as MCP tools (browsermcp.go). The built-in
  `gerdr-browser` skill tells agents.
- `trace start / stop` (chromeext trace.go): a performance trace, the recording kept in the bridge between the two
  calls since `cdp` returns one reply and drops the events after it. Not on the extension's tabs: Tracing isn't in its
  domain allow-list, and the protocol is shared with Annulo's, so traces need the project's browser.
- `copy-secret` (chromeext secrets.go; MCP `copy_secret`): moves a key between pages without the agent reading it. The
  value stays in the backend's memory under a name, per project; `fill` / `type` put it in for `{{secret:name}}`, on the
  hosts named when it was taken only. It is taken out of the text later actions return. Added because every key step
  went to the user by hand. It keeps values out of the conversation, it doesn't stop an agent set on reading one
  (`eval` can return it encoded). Screenshots aren't covered, by the user's choice: the fields are password fields.
- Every open window also gets a fake browser-level CDP endpoint (endpoint.go, `ws://127.0.0.1:<random>/devtools/browser/<random>`,
  one client at a time). It answers what chromedp needs plus `setAutoAttach` with flatten; Playwright
  `connectOverCDP` is untested.

## Showing which window is Gerdr's

Like Claude in Chrome, the page gets a glowing frame plus a cursor
that glides to each mouse event before the extension forwards it, with a ripple on a press (overlay.js, sent in with
`Runtime.evaluate` now and `Page.addScriptToEvaluateOnNewDocument` for later pages). It is drawn by the extension, not
by Gerdr, so the fake CDP endpoint's clients get it too. A `cdp` request with `quiet: true` (next to `tab` /
`method`) skips the cursor and the frame: it marks what isn't the agent's doing (a person's own input, who sees their
own pointer and shouldn't wait for the glide; the Browser pane's screencast and sizing: `Tab.sendBg` / `callQuiet`).
The frame means "an agent is at work on this page right now": each non-quiet command lights it (at most once a second
per tab) and it fades 4 s after the last. Lit for as long as the tab was Gerdr's, it glowed for hours over pages whose
agent had finished, telling the user nothing. Kept out of the agent's way: `pointer-events: none`, a closed
shadow root (snapshot walks only open ones), appended to `<html>` (not in `body.innerText`), hidden during
`Page.captureScreenshot`; built with the CSSOM and Web Animations only, since `innerHTML` / `<style>` fail on pages with
Trusted Types or a strict `style-src` (tested). Every overlay call gives up after 700 ms, since a page paused on an
alert never answers. When the debugger goes (release, the user's Cancel, a blocked site) a content script takes the overlay off the current page (needs `scripting`; fails silently on a site not allowed).

No tab group (dropped in 0.3.5, 2026-12-05): each tab used to go into a blue "Gerdr" group, but Chrome now saves every
group, and closing a window keeps its saved group in the bookmarks bar, so every closed window left one more "Gerdr"
there. Ungrouping before Gerdr's own `close` fixes only that path; a window the user closes is gone before the
extension hears of it, and no extension API deletes a saved group.

Without the group the user couldn't tell an agent's tab from their own, so 0.3.8 (2026-12-17) started each Gerdr tab's
title with a robot, and the toolbar icon shows an "AI" badge while such a tab is active (`badgeTab`, kept). The user
didn't want the robot in the title, so 0.3.10 (2026-12-18) dropped it and brought the group back (`groupTab`): with the
one Gerdr window below there is one group per window instead of one per page, `close` ungroups before removing the
tab, and a released tab is ungrouped, so only a Gerdr window the user closes themselves leaves a saved group behind.
The Go side still strips the robot (`pageTitle`) for profiles running 0.3.8–0.3.9.

One window, a tab per page (0.3.9, 2026-12-18): `open` used to make a new window for every page, and a user whose
agents worked all day ended up with a pile of windows to close one by one. Now the pages go into one "Gerdr" window
(`gerdrWindow`, kept in storage.session; a new one when the user closed it), each a tab, the newest the front tab,
not focused unless asked. Not tabs in the user's own window: their tabs stay theirs, and closing the Gerdr window
clears every agent page. A window bought nothing in visibility: measured on macOS, an unfocused window behind Gerdr
was `hidden` from the start (rAF 0, timers 1/s) just like a background tab, and in both screenshot, click and eval
worked as usual. What a background tab does lose is the Browser pane's frames (Chrome sends none for it, view.go) and
the page's own animations.

Stale code (0.3.6, 2026-12-10): Chrome reads an unpacked extension's manifest and runs its service worker separately,
so after the files changed it kept running the 0.3.4 worker under the 0.3.5 manifest for days. The old code still
grouped every tab, and without the `tabGroups` permission the group stayed untitled. `background.js` therefore writes
its own `VERSION` (a Go test keeps it equal to the manifest's) and `hello` sends both; when they differ the bridge sets
`Profile.Files`, and `gerdr browser status` and Settings → Browser ask for a reload in chrome://extensions.

## How the actions work (and what was measured)

Modelled on Claude in Chrome's tools.

- **snapshot** (page.js, run with Runtime.evaluate): walks the DOM (open shadow roots, same-origin iframes) and lists
  what can be acted on (roles from ARIA / tags, `contenteditable`, `onclick`, `tabindex`, and a pointer cursor that
  the parent doesn't have, which catches div buttons) plus structure (headings, landmarks, dialogs, images with alt).
  Refs `eN` map to elements through WeakRefs kept on a non-enumerable `window` property, so a ref survives later
  snapshots while its element is in the page and fails with "take a new snapshot" once it isn't. Chosen over the
  Accessibility domain's tree: one round trip, our own filtering, and the same object the actions use.
- **click / hover / drag** are `Input.dispatchMouseEvent` at the element's centre after scrolling it into view
  (the page gets isTrusted events). The click reports another element covering that point instead of silently
  clicking it.
- **type** is `Input.insertText`; **key** is `Input.dispatchKeyEvent`, with macOS editing commands (`commands:
  ["selectAll"]` for cmd+a etc.) because synthetic key events don't trigger those shortcuts there. Tested on a
  `contenteditable`: type, cmd+a, Backspace, type again leaves only the second text.
- **scroll** is `scrollBy` from inside the page on the scrollable box under the point. Measured: `Input.dispatchMouseEvent`
  `mouseWheel` never answers in a window that isn't in front (the call hit the 2-minute timeout); clicks, keys and
  `Page.captureScreenshot` work there.
- **screenshot** gives an image in CSS pixels, so a point on it is a click x,y. Not with `clip.scale: 1/devicePixelRatio`:
  in a visible window Chrome re-renders the page at that scale on screen for the capture, and the user sees it flash
  smaller (A/B on a 2x screen: every clip+scale capture flickered, no plain one did). The viewport, and an element
  that fits in it, are captured plain and cropped / scaled in Go (`toCSSPixels`); only `--full` and an element larger
  than the viewport still use Chrome's clip, and still flash.
- **console / network / dialog**: Page, Runtime, Network and Log are enabled when the window opens (on about:blank,
  then `location.replace(url)` so the first load is logged and about:blank stays out of the history); their events
  go into a per-window log (tablog.go). While an alert / confirm is open the page is paused and DevTools calls into it
  don't answer: every call fails fast then, and a call that opens one (a click) returns once it is open; `dialog`
  answers it.

## Installing

Users: the Chrome Web Store, linked from Settings → Browser (`ui/src/components/BrowserSettings.tsx`, which also shows
the connected profiles from `GET /api/browser`, polled while the page shows). Development: chrome://extensions →
Developer mode → Load unpacked → `browser-extension/extension`. Either way Gerdr must have started once since (it
writes the native host manifest); the extension's toolbar popup shows Connected.
`browser-extension/scripts/pack.sh` builds the store zip (without the `key`).
The Chrome Web Store listing (texts, permission justifications, privacy answers, what to change once listed) is
`browser-extension/store/listing.md`; `store/render.sh` renders its screenshots. Privacy policy: https://gerdr.dev/privacy.

## Known gaps

- Windows opened before Gerdr restarted stay in Chrome (still debugged by the extension) but Gerdr no longer knows
  them; close them by hand.
- Cross-origin iframes aren't in the snapshot (they are separate targets the extension doesn't attach).
- No "find by description" with a model (Claude in Chrome's `find`): `snapshot --find <text>` instead.
