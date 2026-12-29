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
  "addonStores": ["./addons"],
  "defaultPanels": ["studio/studio"],
  "defaultAgent": "studio",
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
- **The name is put in when a text is shown**, not in each text: `t()` and `i18n.S` go through `rename`
  (`ui/src/lib/edition.ts`, `edition.Rename`, the same rule in both, change them together). It replaces the word
  "Gerdr" and the two folders; Gerdr Connect and identifiers (`gerdr`, `GERDR_…`) stay. So write texts as usual. Text
  that doesn't pass through those two (a string in JSX, the chat package's own) needs `APP_NAME` or `rename()`.
- **Model prompts keep saying Gerdr**, since the skills and the command are named that; `edition.Prompt` at the top
  tells the agent which product it is in.
- **Add-ons in the bundle update with the App** (`updateBundled` in `internal/addons/defaults.go`), and `./addons` is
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

## Not done

Packaging: the App's name, icon, bundle id and signature are still Gerdr's in `desktop/`, and `desktop/main.js` has the
port 7870 in it. Those files are the frozen half (tools/shell-id.sh), so changing them costs every Gerdr user a whole
download: do it in one go (docs/dev/SHELL.md).
