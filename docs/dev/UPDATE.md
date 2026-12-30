# Desktop App updates

> **Since 2026-11-20** the App is split in two (docs/dev/SHELL.md): a frozen part (Electron, the loader
> `desktop/main.js`, `preload.js`, packaging; what `tools/shell-id.sh` covers) and a hot part inside the gerdr binary
> (`internal/desktop`: the core, `internal/selfupdate` with it, and the main-process script). A backend update carries
> the hot part; one whose `HotID` differs from the running core's restarts the App when idle instead of only the
> backend (`internal/desktop/app.go` applyUpdate). Where this page says `desktop/core`, read `internal/desktop`.

> **Now (2026-11-18)**: the App is Electron again on macOS and Windows (docs/dev/WHY-ELECTRON-COMEBACK.md):
> `desktop/main.js` with the Go core `desktop/core` beside it, which runs `internal/selfupdate` as the Lightron shells
> did (`desktop/core/app.go`, `platform_*.go`: a dmg swapped in on macOS, the installer run with /S on Windows). Its
> shell id covers the App's files (`tools/shell-id.sh`), so a Lightron App sees another id and installs it whole.
>
> Before: since 0.2.21 the shells were `tools/chromeshell` (macOS) and `tools/winshell` (Windows, both deleted), sharing
> `internal/selfupdate`, a Go port of the updater below (same feed, same rules: backend-only when the shell id matches,
> applied when idle; the whole package on a click otherwise). The shell id is `tools/shell-id.sh` (the shells' files and
> the Lightron version in go.mod, so a Lightron upgrade is a whole-package update); `desktop/feed.sh` writes it. Electron Apps still out there see a different id and install the new shell's dmg on their next update.
> The rest of this page describes the Electron shell, the design the port follows; its files (`desktop/updater.js`,
> `desktop/main.js`, `desktop/shell-id.sh`) were deleted after 0.2.34 and are in git history.

Code: `internal/selfupdate` (download, pick the backend, install a whole App), `desktop/core/app.go` and
`platform_*.go` (when and how to apply), `tools/shell-id.sh` + `desktop/feed.sh` (what a release publishes),
`cmd/gerdr/attach.go` (the background service).

## macOS release signing

The macOS job in `.github/workflows/release.yml` uses these repository secrets.

- `GERDR_DEVID_P12_B64` and `GERDR_DEVID_P12_PASS` hold a base64-encoded, password-protected PKCS#12 file
  with one Developer ID Application identity and its password. The job derives the team ID from the certificate.
- `GERDR_NOTARY_APPLE_ID` and `GERDR_NOTARY_PASSWORD` hold the Apple account and an app-specific password
  for Apple's notary service. The job stores the profile in its temporary keychain.

The backend gets a secure timestamp and hardened runtime before compression. Electron's signer handles the
nested helpers and framework. Packaging verifies that the backend in the App matches the standalone binary.
For new disk images, `desktop/notarize.sh` submits each signed DMG, waits for acceptance and staples the ticket
before the feed hashes it. For backend-only updates it submits the signed executables together in a temporary zip.
Raw executables cannot be stapled. A failed submission blocks publication.

For local release checks, export `GERDR_SIGN_ID` with the complete Developer ID Application identity name and use
a `notarytool` keychain profile named `gerdr-notary` (override with `GERDR_NOTARY_PROFILE`). `make app / dmg /
install` without an override use the releases' Developer ID when the keychain has it (`desktop/sign-id.sh
--release-first`; its timestamp needs the network), else the development identity. Changing signing identities can require a one-time renewal
of screen recording and accessibility permissions.

## Two sizes

The App is an Electron shell (~130MB, rarely changes) around the Go backend (~38MB, ~10MB compressed, carries the UI).
A release (`.github/workflows/release.yml`) publishes, next to the dmgs:

- `gerdr-<v>-darwin-<arch>.br`: the backend alone, brotli (`desktop/compress.js`; ~25% smaller than gzip, Node unpacks it natively).
- `notes` in `update.json` (optional; `{"zh": "…", "en": "…"}`, up to 2000 characters each): what the version changed, in the
  publisher's words. The updater keeps the last ones in `<data>/update-notes.json` and hands them to the page with the
  status, which shows them for that version only: on the update waiting (toast, Settings → Version), and once it is
  in ("updated to", Settings), as most updates go in by themselves. Gerdr's own releases don't write any yet; an
  edition's `tools/edition/feed.sh` takes them as its last argument.
- `update.json`: version, the **shell id** it was built against, size + sha256 of every package. The App reads it
  from `releases/latest/download/update.json` (a redirect, no API rate limit), via `net.fetch` (system proxy).
- A download that breaks goes on from where it was (`Range`), at the next try and at the next check; only tries that got
  no further count as failed. The whole file's sha256 decides at the end, and a mismatch starts it over.

Shell id = hash of `main.js preload.js updater.js i18n.js package.json res/*` (`shell-id.sh`); `build.sh` writes it into the
packaged `package.json` as `gerdrShell`. Same id → download only the backend to
`~/Library/Application Support/Gerdr/backend/<v>/gerdr`, `current.json` names it, and `main.js` runs it instead of
the bundle's (whichever is newer, so installing a newer App by hand wins). Different id → download the dmg, then on a
click copy the new bundle next to the old one and swap them with two renames after quitting (copying straight into
/Applications can be stopped halfway, see Makefile `install`); anything unusual (translocated, run off a dmg,
unwritable dir) → open the dmg instead.

- **A missing backend is not an App update** (2026-12-10). The `app` entries are usually copied over from an older
  release (below), so under the same shell an `app` entry is the package this shell came from. v0.2.80 went out as
  latest with the Windows backend alone (the macOS job got no runner and was cancelled, and the release job's
  `!failure()` let a cancelled job through): every Mac saw 0.2.80, found no backend for itself and fell back to the
  0.2.54 dmg. Now a same-shell feed without this platform's backend offers nothing ("no package for …"). The release
  job needs mac and windows to have succeeded, and checks before publishing that update.json has every desktop
  platform's backend: v0.2.81 went out the same way under `!contains(needs.*.result, 'cancelled')`, so the result a
  job that never got a runner reports can't be relied on.

- **One App install at a time, and only a whole bundle** (2026-12-10). After v0.2.80 sent Macs to the 0.2.54 dmg, a
  user's /Applications/Gerdr.app was left without `Contents/Frameworks` and `Info.plist` and crashed at launch
  ("Library not loaded: Electron Framework"). The App branch of `applyUpdate` had no in-flight guard and the button
  stayed clickable through the 10-30s of mounting and copying, so a second click ran a second `installApp` on the same
  staged bundle and the same mount point, with two swap scripts racing over `Gerdr.app` / `Gerdr.app.old`. Now the App
  branch holds `applying` (the status says "applying", which disables the button), and `installApp` runs
  `codesign --verify --deep --strict` on the copy before scheduling the swap (0.2s; a bundle missing any file fails
  it), falling back to opening the dmg.

### Incremental releases

The workflow's `plan` job only rebuilds what changed, judged from the latest release's own feeds plus git:

- dmgs: rebuilt when the current shell id ≠ that `update.json`'s `shell`, or `git diff v<dmg's version> HEAD -- desktop/`
  isn't empty (the dmg's version comes from its file name; signing and builder config sit in desktop/ outside the id).
  Otherwise the mac job only runs `build.sh mac-backend` and the release job copies the previous dmgs in.
  Copied, not linked: an App on an older shell builds the dmg URL from **this** feed's version
  (`releases/download/v<new>/Gerdr-<old>-mac-arm64.dmg`), and changing that would itself change the shell id. Someone
  installing the copied (older) dmg gets the new backend on the first check.
- Windows installer (setup.exe): the same rule as the dmgs, with its own version (from its file name in `update.json`).
  Otherwise the windows job builds only `gerdr.exe` and its `.br`, on a Linux runner (no Electron, packager or
  makensis needed), and the release job copies the previous setup.exe in. The full package was ~8 of a backend-only
  release's ~9 minutes.
- apk: rebuilt when `git diff v<android.json's version> HEAD -- android/ mobile/ internal/connectpair/ go.mod` isn't empty (go.mod: the
  phone's connection library, dialhome, is a module). Otherwise the previous
  `android.json` is published unchanged (`AppUpdate.kt` downloads from the tag it names) and the apk copied for the
  release page.

Comparing against the version a package was actually built at (not just the previous release) keeps a run of
backend-only releases from missing a change. Anything unexpected (no previous release, a platform missing) → full
build. A manual run can force a full build with the `full` input (it doesn't publish, so to publish a forced full build,
touch a file in desktop/ or android/).

**Touching any file the shell id covers makes the next release a full download for everyone.** Keep shell changes rare,
and keep the shell ↔ page bridge tolerant: an old shell runs new backends (and their UI) for a long time.

Never write into the bundle: it breaks the code signature, and macOS App Management can block it.

Releases and local builds both update: versions compare as `[x, y, z, commits past the tag]`, so a `make app`
build (`0.2.3-5-gabc`, maybe `-dirty`) is behind the next release (`0.2.4`) and takes it, but never goes back to the
release it was built on top of. Versions that aren't a tag or git describe (`0.1.0-dev`), `GERDR_BIN` and
`GERDR_NO_UPDATE=1` don't update. Apps from before v0.2.4 have no updater: they need one manual install.

## When to apply: only when nothing would be cut off

A backend restart kills running turns, pending permission requests, background tasks (memory only) and terminals
(Gerdr's child PTYs). Idle sessions don't care: the next message resumes them. `GET /api/busy` counts the four;
for terminals only those with a program running, not a shell at its prompt (ARCHITECTURE.md, terminals).

- The shell polls it every minute. Backend update waiting + all zero → restart the backend by itself. Otherwise the
  page shows a toast (`window.gerdr.appUpdate`, an older UI without the hook gets a system notification); "update now"
  with something running asks first, offering "when idle".
- A whole-App update always waits for a click (it closes the windows). With the background service on, that click
  doesn't ask again: nothing is cut off (agents run in the service, appAttach moves it over once idle), and the toast /
  Settings already said so; a second dialog warning that agents "will be cut off" contradicted them. Without the
  service (and always on Windows, which has none) it asks "now / cancel" only: "when idle" never applied an App
  update, since the poll applies backends only.
- Settings → 版本 has an "automatic updates" switch (on by default; `update-prefs.json` in userData, kept by the
  shell since it decides before any page is up). Off: no checks on the 4-hour timer, and a downloaded backend waits
  for "update now" (or "when idle" picked in that dialog). Catching the service up with a hand-installed App isn't
  held back: that's `backend().bundled`, not a downloaded release. Only shells that send `auto` in the status show it.
- Background service (on by default, docs/dev/SERVICE.md): the App's backend only attaches to it, so restarting that
  does nothing. The attacher (`appAttach`) restarts an outdated service only when `/api/busy` is all zero, checking
  every 10s, unless started with `GERDR_UPGRADE_NOW=1` (the shell sets it when the person chose "now" or it just saw
  idle). If the service runs a different file than ours (a downloaded backend moved it), it rewrites the plist
  (`InstalledExec` ≠ ours → `Install`), since a kickstart would restart the old file.
  `GERDR_UPGRADE_NOW` covers only the update the attacher was started for: it is dropped after one restart or when
  its binary changes again. Kept for the process's whole life, every later `make install` restarted the service at
  once, cutting off running turns.

Local builds follow the same rule: `make install` swaps the bundle under the running App, and `appAttach` re-reads
its own binary's buildID every round, so it notices and restarts the service once idle. Staleness is decided by
`Build` (file mtime + size), not the compiled-in version, which stays the old one in a process whose file was replaced.
That only covers a backend running from the bundle. When the App runs a downloaded one (`backend/gerdr`), the
bundle swap doesn't touch that file, so the shell has to notice: `updater.backend()` takes the bundle's version from
the binary on disk (`gerdr version`, re-run when its mtime + size change), not `app.getVersion()`, which is frozen at
App start. A newer bundle then wins over the download, `noteRunning` marks it pending, and the 15s poll restarts the
backend once idle (whose `appAttach` then moves the service over). Before this, the service stayed on the download
until the App was reopened.

## macOS: a downloaded backend runs from one fixed path

The shell downloads into `<data>/backend/<v>/gerdr` (`current.json` names it), but on macOS starts it from
`<data>/backend/gerdr`: `selfupdate.Place` renames it there right before starting it (`startBackend`,
`startNewBackend`). Why: privacy grants (Downloads folder, controlling Finder, Accessibility) for a binary outside any
.app are keyed by its path (plus its signature's requirement, kept stable by desktop/sign-id.sh). With the version in
the path, every backend-only update was a new program to macOS and the person was asked again for everything.

- Moved only when started, never at download: an attacher running from the fixed file re-reads it every round
  (appAttach) and would restart the service once idle, even with automatic updates off.
- A rename, not a copy into the file: the service may be running the old one (it keeps its inode), and macOS kills a
  process whose signed binary is modified in place.
- Which version sits there is asked from the file (`gerdr version`, cached by mtime + size), no marker file to fall
  out of step. The service's plist then names the fixed path, so later updates are a plain restart, not a move.
- Windows keeps running from the download directory: no such grants, and a running exe can't be replaced.
- The download directory of the App's own process stays (empty) until the next start (`isOwnDir`). An App relaunched
  for an update hands its core over to `<data>/backend/<v>/gerdr` (the fixed file is still the old version), and the
  move then emptied and removed that directory. macOS's Security framework fails `SecPolicyCreateSSL` in a process
  whose executable's directory is gone (golang/go#68557), so every update check the core made after that said
  "tls: failed to verify certificate: SecPolicyCreateSSL error: 0"; restarting the backend didn't help, quitting the
  App did. Moving the file away is fine, only the directory counts (measured).

Not done: keeping turns alive across a restart. That needs agent processes and PTYs owned by a small long-lived holder
(like a tmux server / containerd-shim) that Gerdr reconnects to, plus replaying in-flight protocol state.

## Official panels update with Gerdr

The Superagent panel lives in its own repository but runs on Gerdr's panel API, so it moves with Gerdr's releases
(`internal/work/official.go`, called from `server/panelupdates.go`): the first start of a new Gerdr version pulls every
panel installed from `github.com/gerdr-dev/gerdr-panel-superagent` from GitHub, as `gerdr panel update` does (the
person's own changes rebased on top). Once per version (`<GERDR_DIR>/official-panels.version`), never on a downgrade or
a dev build, and not when the panel's latest says in `ui/ui.json` `minGerdr` that it needs a newer Gerdr. A panel
installed from anywhere else (a fork, the local clone it's developed in) is left alone. Other panels only show that an
update waits (the person didn't want those applied under them). Nothing is written into the binary at release: tried
first, dropped the same day for "just pull it from GitHub".

## From a phone (or any device without the shell)

Settings → 版本 on a phone over remote access has no shell to ask. A page inside the App relays instead
(`internal/server/appupdate.go`, `ui/src/lib/native.ts` relayUpdate): it PUTs the status the shell pushes to it
to `/api/app-update` (local door only), re-sending every 30s. The phone reads it there and gets changes over `/ws`
(`app_update`). A button pressed on the phone goes `POST /api/app-update/op` → `/ws` `app_update_op` addressed to
the reporting page's client id → that page calls the same shell message its own button would.

The relay itself needs nothing from the shell, so it only works while the App has a window open; past 90s without
a report the phone shows nothing. "Apply" from the phone while something would be cut off can't go to the shell as
is: the shell would ask in a dialog on the computer, which nobody at the phone can answer. So the backend answers 409
`code: "busy"`, the phone asks in its own confirmation ("Restart now"), and the confirmed click comes back with
`force`, relayed as `{apply: true, force: true}`, which the shell (`desktop/core/app.go` applyUpdate `confirmed`)
takes as already answered. A new App with the background service on cuts nothing off, so that one isn't asked about.
A shell from before `force` ignores it and asks on the computer.
