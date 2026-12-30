# Editions: a product built on Gerdr

A product can ship Gerdr's App under its own name, with its own add-on and panel in it, beside a Gerdr on the same
computer. It does that by putting a folder with an `edition.json` in the bundle; it doesn't fork Gerdr. Without that
folder every answer is Gerdr's own and nothing changes.

```
<App>/Contents/Resources/        (Windows: resources\)
  gerdr
  edition/
    edition.json
    addons/<id>/                 its add-ons, a store like any other folder of add-ons
    bin/                         programs its add-ons call, tried before the add-on downloads one
```

```json
{
  "id": "com.example.studio",
  "name": "Example Studio",
  "publisher": "Example",
  "about": { "zh": "…", "en": "Make things with AI" },
  "dataDir": ".example-studio",
  "filesDir": "Example Studio",
  "port": 7815,
  "lanPort": 7816,
  "updateFeed": "https://example.com/studio/update.json",
  "addonStores": ["https://example.com/studio/addon-store.json"],
  "addonSeed": "./addons",
  "defaultPanels": ["studio/studio"],
  "defaultAgent": "studio",
  "env": { "STUDIO_NO_AUTO_UPDATE": "1" },
  "simple": { "rail": ["default/studio"], "settings": ["general", "notify", "roles", "update"] }
}
```

Every field is described on `edition.Edition` (`internal/edition`). What isn't obvious:

- **`GERDR_EDITION` says which folder**, not the program's own path: a downloaded backend runs from the data
  directory, and an agent's `gerdr` command has to land in the same product. The App's core sets it from its own bundle
  (`edition.Adopt`, which also clears one inherited from the terminal the App was opened in); it goes on through the
  backend, the background service's plist and the environment of agents.
- **A broken edition.json stops the program.** Carrying on as Gerdr would open `~/.gerdr`, the person's Gerdr, with
  another product's App.
- **Two products share nothing**: data directory, files directory, ports, launchd label, bundle id. Check a new
  machine-wide thing (a port, a plist, a registered handler) for this. The browser extension reaches one program per
  computer, so an edition leaves it to Gerdr unless it sets `browserExtension`.
- **No `updateFeed`, no updates.** Falling back to Gerdr's feed would replace the product with Gerdr.
- **A program in `bin/` must not update itself.** It would rewrite a file inside the App: on macOS that breaks the
  signature, and the new version can be outside the range its add-on accepts. If it is switched off by a variable, set
  that in `env`: it reaches everything the backend starts (`sysenv.ChildEnv`), an agent calling the program by itself too.
- **An agent that types the command's name gets the copy the add-on uses.** `bin/` is last on PATH, so a copy the person
  installed answers first, in any version. When the one chosen for an add-on in `defaultPanels` (its
  `commandDependencies`) isn't what PATH finds, its folder goes ahead of PATH for what the backend starts
  (`addons.pinCommand`, `sysenv.SetCommandDir`). The person's own terminal, and Gerdr itself, are left as they are.
- **The name is put in when a text is shown**, not in each text: `t()` and `i18n.S` go through `rename`
  (`ui/src/lib/edition.ts`, `edition.Rename`, the same rule in both, change them together). It replaces the word
  "Gerdr" and the two folders; Gerdr Connect and identifiers (`gerdr`, `GERDR_…`) stay. So write texts as usual. Text
  that doesn't pass through those two (a string in JSX, the chat package's own) needs `APP_NAME` or `rename()`.
- **Its name in another language comes from its add-on**: `"appName"` in `i18n.<locale>` of the `addon.json` behind the
  first of `defaultPanels` (`edition.NameIn`). Not a field of `edition.json`: that is in the signed App, so adding a
  word there is a whole download for everyone. `name` stays what the system shows (Dock, Start menu, the program).
- **Model prompts keep saying Gerdr**, since the skills and the command are named that; `edition.Prompt` at the top
  tells the agent which product it is in.
- **Its add-ons update on their own from its web store** (`addonStores` with a list on its site, docs/dev/ADDONS.md):
  they change far more often than the App and are a thousandth of its size. The copies in the bundle (`addonSeed`) are for
  the first start and for a new App that needs newer ones. Without a site, `"addonStores": ["./addons"]` alone makes the
  bundle the store: they then update only with the App (`updateBundled` in `internal/addons/defaults.go`). `./addons` is
  stored relative, or moving the App would break it.

## The simple interface

`simple` is what is left of the interface at first: the listed panels on the rail and the listed pages of Settings.
"Show advanced features" (Settings → General; `gerdr config set advanced true`) brings back all of Gerdr. It only hides:
the commands, routes and shortcuts work either way, so an agent or a link never hits a wall. The UI asks `useSimple()`
(`ui/src/lib/simple.ts`). Hide by these lists, never by a product's id.

## Trying one

```
GERDR_EDITION=/abs/path/to/edition GERDR_UI=$PWD/ui go run ./cmd/gerdr
```

Its data goes to the edition's own folder. From inside a Gerdr session unset the inherited `GERDR_*` first, or it opens
that Gerdr's data.

## Packing it

```
tools/edition/pack.sh <edition dir> <out dir> [darwin-arm64|darwin-x64|win32-x64 …]     # the App and its installer
tools/edition/pack.sh --backends <edition dir> <out dir> [platform …]                   # only the backend, for an update
tools/edition/feed.sh <edition dir> <out dir> <version> [the update.json out now] [notes.json]       # the updateFeed
```

The edition's source folder also has what only packing needs: `icon.png` (1024×1024), `icon-mac.png` (with macOS's
margins, if it has one) and `bin-<platform>/` (they become `edition/bin`). `icon.svg` stays in the App: the page's icon.

- **It leaves Gerdr's frozen files as they are.** `desktop/package.sh`, `pack.js` and `installer.nsi` are in Gerdr's
  shell id (tools/shell-id.sh); a parameter added there for an edition costs every Gerdr user a whole download. So the
  script calls `pack.js` and fills in the maker's name afterwards, then seals the App again.
- The Windows installer closes a running App before it removes anything, and the uninstaller too (`tools/edition/running.nsh`, put into
  the copy of `installer.nsi`). Gerdr's own installer still doesn't: docs/dev/todo/installer-running-app.md.
- `desktop/main.js` needs no edition either: it takes the App's name from the bundle, and the page's port from the
  backend once that is up (7870 in it only feeds switches nobody uses any more). Its two error boxes still say Gerdr.
- The package's shell id (`tools/edition/shell-id.sh`) covers the edition's files too, every platform's `bin-*` whichever
  is packed: have them all there each time, or the same App gets another id and everyone downloads the whole package.
  The add-ons count only without a web store (`addonSeed`): with one they update by themselves.
- Versions: `VERSION=x.y.z-N-g<commit>`, with N going up at each release (a date and a number: 26123001). The product
  releases between Gerdr's tags, sometimes twice from one commit, and only x.y.z and N are compared; x.y.z stays Gerdr's,
  which is what add-ons compare `minGerdr` with.
- Taking a release back is a new release of the older code with a higher N: the updater never goes down.
- The feed can name its files by `https://` address, for a site that can hold the list but not the packages.
- Not notarized: run `desktop/notarize.sh` on the dmg before giving it to anyone.

To try the packed App beside one in use, change `id`, `dataDir` and the ports in a copy's edition.json, sign it again and
set `GERDR_SHELL_DATA`: the App installs its background service at the first start, under that id.
