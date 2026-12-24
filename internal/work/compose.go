package work

import (
	"os"
	"path/filepath"
	"strings"
)

// A panel can be on another panel's screen: its ui/ui.json names that panel ("base": "superagent", or "code" for
// Code's) and its screen.tsx (ScreenFile) draws what it adds there, other panels' pages in the regions Gerdr gives a
// screen (core UnderList under the sidebar's list, RightColumn beside the panes). Picking it shows the base's screen
// with that. The UI side is ui/src/lib/compose.ts and core/sections.tsx; docs/dev/COMPOSE.md.
//
// Why code, not a layout in ui.json (the person, 2026-12-10): a JSON "compose" the screen wrote into grew a key per
// arrangement (lists hidden, entries, tiles, then menus) until it was harder to write than JSX — "现在 json 那么复杂，
// 反而不如直接写 jsx 了". The person still arranges on the screen (Alt held, dragging), and that changes the code: Gerdr
// makes the plain steps itself (screen.go) and tells the panel's agent the rest; what they change as they work
// (heights, folding) is state in the layout.

// ScreenFile is a panel's additions to its screen, relative to the panel's directory: other panels' pages in the
// regions Gerdr gives a screen. It is the person's, not the panel author's: what they arrange with ⌥ is written there
// by Gerdr (screen.go) or, a step it can't place, by the panel's agent, and a panel's repository never carries it (excludeScreen), so an update of an installed panel
// can't conflict with it. Drawn by the panel's mount (uisite screenFile).
const ScreenFile = "ui/src/screen.tsx"

// basedScreen is the screen.tsx a panel on another's screen starts with: nothing added yet, and how to add.
const basedScreen = `import { UnderList } from "@gerdr/core";

// What the person adds to this panel's screen. This panel is on another panel's screen (ui.json "base"): picking it
// shows that screen with what this file draws. Only Gerdr's regions show from here:
//
//   <UnderList>   under the sidebar's list: <Section id="content" panel="content" /> (a block),
//                 <Tiles><Tile panel="content" path="/library" /></Tiles> (small entries opening a page)
//   <RightColumn> a column right of the panes: <Assistant /> (the agent of what the main area is on),
//                 <Browser id="browser" follow />, Sections
//
// ` + "`gerdr panel list`" + ` shows what each panel offers (config.parts). Heights, folding and the page each piece is on are the
// person's, kept by Gerdr: don't put them here. The person arranges this screen by holding ⌃⌥ (Ctrl+Alt) and dragging:
// Gerdr writes plain changes here itself (read this file again before changing it), and you get as a message what it
// couldn't place: change this file to match. AGENTS.md, "Other panels' pages in yours".
export default function Screen() {
  return <UnderList>{null}</UnderList>;
}
`

// NewBasedPanel adds panel name to project on base's screen ("code", or a panel of the project), titled title (none:
// its name): a panel like any (its agent, functions, files), whose ui.json names the base and whose screen.tsx starts
// with nothing added. Both are written before the panel's usual files go in, so those leave them as they are (install:
// a file that isn't what Gerdr ships counts as the person's).
func (r *Runner) NewBasedPanel(project, name, title, base string) (string, error) {
	base = strings.TrimSpace(base)
	if base == "" {
		base = "code"
	}
	return r.addPanel(project, name, func(dir string) error {
		if err := os.MkdirAll(filepath.Join(dir, "ui", "src"), 0o755); err != nil {
			return err
		}
		cfg := map[string]any{"icon": "compass", "base": base}
		if title != "" {
			cfg["title"] = title
		}
		if err := writeJSONMap(filepath.Join(dir, "ui", uiFile), cfg); err != nil {
			return err
		}
		return os.WriteFile(filepath.Join(dir, filepath.FromSlash(ScreenFile)), []byte(basedScreen), 0o644)
	})
}

// excludeScreen keeps a panel's screen.tsx out of its git repository (.git/info/exclude, which is this clone's own):
// the person's arrangement isn't the panel's code. Committed, it would be pushed with the panel, and an update pulling
// a screen.tsx of the author's would refuse to overwrite the person's. Best effort, like user/.
func excludeScreen(dir string) {
	info := filepath.Join(dir, ".git", "info")
	if st, err := os.Stat(filepath.Join(dir, ".git")); err != nil || !st.IsDir() {
		return
	}
	p := filepath.Join(info, "exclude")
	line := "/" + ScreenFile
	cur, _ := os.ReadFile(p)
	for _, l := range strings.Split(string(cur), "\n") {
		if strings.TrimSpace(l) == line {
			return
		}
	}
	if os.MkdirAll(info, 0o755) != nil {
		return
	}
	text := string(cur)
	if text != "" && !strings.HasSuffix(text, "\n") {
		text += "\n"
	}
	text += "# The person's additions to this panel's screen, not the panel's code (Gerdr writes this line)\n" + line + "\n"
	_ = os.WriteFile(p, []byte(text), 0o644)
}
