package uisite

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func writeFiles(t *testing.T, dir string, files map[string]string) {
	t.Helper()
	for name, s := range files {
		p := filepath.Join(dir, filepath.FromSlash(name))
		if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(p, []byte(s), 0o644); err != nil {
			t.Fatal(err)
		}
	}
}

// A mounted UI compiles into the host's graph: its own files under @m/<name>/, @gerdr/core and the host's workspace
// packages resolving to the host's files, its packages in the one import map.
func TestMountSharesTheHostGraph(t *testing.T) {
	host, work := t.TempDir(), t.TempDir()
	writeFiles(t, host, map[string]string{
		"package.json":               `{"dependencies":{"react":"19.3.1","react-dom":"19.3.1","react-router":"7.18.5","react-refresh":"0.19.0","@gerdr/chat":"workspace:*"}}`,
		"packages/chat/package.json": `{"name":"@gerdr/chat"}`,
		"packages/chat/src/index.ts": `export const chat = 1;`,
		"src/index.css":              `:root { --a: 1; }`,
		"src/core/index.ts":          `export const core = 1;`,
		"src/pages/index.tsx":        `export default function P() { return null }`,
	})
	writeFiles(t, work, map[string]string{
		"package.json":        `{"dependencies":{"react":"18.0.0","clsx":"2.1.1"}}`,
		"ui.json":             `{"title":"Board","chat":false}`,
		"src/index.css":       ":root { --background: red; }\n.dark { --background: black; }\n.okr { color: red; }\n@media (max-width: 700px) { body .x { color: blue; } }\n@theme inline { --color-x: var(--x); }",
		"src/lib/x.ts":        `export const x = 1; export const p = __GERDR_PROJECT__; export const q = decodeURIComponent(location.pathname.split("/")[2] || "default");`,
		"src/layout.tsx":      `import { Outlet } from "react-router"; export default function L() { return <Outlet /> }`,
		"src/pages/index.tsx": `import clsx from "clsx"; import { core } from "@gerdr/core"; import { chat } from "@gerdr/chat"; import { x } from "@/lib/x"; export default function P() { return clsx(core, chat, x) }`,
		"src/pages/board.tsx": `import { x } from "../lib/x"; export default function B() { return x }`,
		"src/cards.tsx":       `export function TaskCard() { return null }`,
	})
	r := New(host, t.TempDir(), nil)
	r.Mount("lb", work)
	r.Mount("lb~看板", work) // a panel with a non-ASCII name: its local imports must still be linked
	b := r.ensure()
	if b.fatal != "" {
		t.Fatalf("host fatal: %s", b.fatal)
	}
	if code := b.served["@m/lb~看板/src/pages/board.tsx"].code; strings.Contains(code, depPlaceholder) || !strings.Contains(code, "/_ui/m/@m/lb~看板/src/lib/x.ts?v=") {
		t.Errorf("non-ASCII mount not linked:\n%s", code)
	}
	if code := b.served["@m/lb~看板/src/lib/x.ts"].code; !strings.Contains(code, `p = "lb/看板"`) {
		t.Errorf("a panel's __GERDR_PROJECT__ is its key:\n%s", code)
	}
	mi := b.mounts["lb"]
	if mi.Error != "" || mi.Entry == "" || mi.Cards == "" {
		t.Fatalf("mount: %+v", mi)
	}
	if mi.Config["chat"] != false {
		t.Errorf("config %v", mi.Config)
	}
	for _, p := range []string{"@m/lb/src/pages/index.tsx", "@m/lb/src/lib/x.ts", "@m/lb/src/layout.tsx", "src/core/index.ts", "packages/chat/src/index.ts", "@m/lb/@entry.js"} {
		if _, ok := b.served[p]; !ok {
			t.Errorf("%s not served", p)
		}
	}
	if code := b.served["@m/lb/src/pages/index.tsx"].code; !strings.Contains(code, "/_ui/m/src/core/index.ts?v=") || !strings.Contains(code, "/_ui/m/@m/lb/src/lib/x.ts?v=") {
		t.Errorf("links:\n%s", code)
	}
	if code := b.served["@m/lb/src/lib/x.ts"].code; !strings.Contains(code, `p = "lb"`) || !strings.Contains(code, `q = "lb"`) {
		t.Errorf("__GERDR_PROJECT__ not defined:\n%s", code)
	}
	if !strings.Contains(b.importMap["react"], "react@19.3.1") {
		t.Errorf("react should be the host's: %s", b.importMap["react"])
	}
	if !strings.Contains(b.importMap["clsx"], "clsx@2.1.1") {
		t.Errorf("clsx from the mount's package.json: %v", b.importMap)
	}
	if m := b.manifest["@m/lb/src/pages/index.tsx"]; !m.Lazy {
		t.Error("a mount's modules are loaded when it's shown, not preloaded")
	}
	sel := `[data-gerdr-mount="lb"]`
	for _, want := range []string{"@scope (" + sel + ")", ":scope {", ":where(.dark) :scope {", "@theme inline {", "@media (max-width: 700px) {\n@scope"} {
		if !strings.Contains(b.css, want) {
			t.Errorf("css lacks %q:\n%s", want, b.css)
		}
	}
	if strings.Contains(b.css, "@scope ("+sel+") {\n@theme") {
		t.Error("@theme must stay global")
	}
}

// A panel's src/screen.tsx (the person's additions to its screen) is drawn by its entry, hidden beside its layout; a
// panel without one gets none, and one added later is picked up by the next build.
func TestMountScreen(t *testing.T) {
	host, work := t.TempDir(), t.TempDir()
	writeFiles(t, host, map[string]string{
		"package.json":        `{"dependencies":{"react":"19.3.1","react-dom":"19.3.1","react-router":"7.18.5","react-refresh":"0.19.0"}}`,
		"src/pages/index.tsx": `export default function P() { return null }`,
	})
	writeFiles(t, work, map[string]string{
		"package.json":        `{"dependencies":{}}`,
		"src/pages/index.tsx": `export default function P() { return null }`,
	})
	r := New(host, t.TempDir(), nil)
	r.Mount("lb", work)
	entry := func(b *build) string {
		t.Helper()
		if mi := b.mounts["lb"]; mi.Error != "" || mi.Entry == "" {
			t.Fatalf("mount: %+v", mi)
		}
		return b.served["@m/lb/@entry.js"].code
	}
	if code := entry(r.ensure()); !strings.Contains(code, "const Screen = null;") {
		t.Fatalf("no screen.tsx, yet the entry draws one:\n%s", code)
	}
	writeFiles(t, work, map[string]string{"src/screen.tsx": `export default function Screen() { return null }`})
	r.mu.Lock()
	r.cur.sig = ""
	r.mu.Unlock()
	b := r.ensure()
	code := entry(b)
	if !strings.Contains(code, `import Screen from "/_ui/m/@m/lb/src/screen.tsx?v=`) || !strings.Contains(code, "Screen ? WithScreen : Layout") {
		t.Fatalf("screen.tsx not drawn:\n%s", code)
	}
	if _, ok := b.served["@m/lb/src/screen.tsx"]; !ok {
		t.Fatal("screen.tsx not served")
	}
}

// A panel's user/ui/ (beside its ui/) is the person's code: compiled into the mount as "user/…", its imports reach the
// panel's own src/ and each other, and the mount lists each file's module URL (MountInfo.user) for pages to load.
func TestMountUserFiles(t *testing.T) {
	host, panel := t.TempDir(), t.TempDir()
	work := filepath.Join(panel, "ui")
	writeFiles(t, host, map[string]string{
		"package.json":        `{"dependencies":{"react":"19.3.1","react-dom":"19.3.1","react-router":"7.18.5","react-refresh":"0.19.0"}}`,
		"src/pages/index.tsx": `export default function P() { return null }`,
	})
	writeFiles(t, panel, map[string]string{
		"ui/package.json":        `{"dependencies":{}}`,
		"ui/src/pages/index.tsx": `export default function P() { return null }`,
		"ui/src/api.ts":          `export const api = 1;`,
		"user/ui/views/树.tsx":    `import { api } from "@/api"; import { n } from "./part"; export default function Tree() { return api + n }`,
		"user/ui/views/part.ts":  `export const n = 2;`,
		"user/ui/views/notes.md": `not code`,
	})
	r := New(host, t.TempDir(), nil)
	r.Mount("p~content", work)
	b := r.ensure()
	mi := b.mounts["p~content"]
	if mi.Error != "" {
		t.Fatalf("mount: %s", mi.Error)
	}
	if !strings.Contains(mi.User["views/树.tsx"], "/_ui/m/@m/p~content/user/views/树.tsx?v=") || mi.User["views/part.ts"] == "" || mi.User["views/notes.md"] != "" {
		t.Fatalf("user files: %v", mi.User)
	}
	code := b.served["@m/p~content/user/views/树.tsx"].code
	if !strings.Contains(code, "/_ui/m/@m/p~content/src/api.ts?v=") || !strings.Contains(code, "/_ui/m/@m/p~content/user/views/part.ts?v=") {
		t.Fatalf("links:\n%s", code)
	}
}

// A mount's broken file is the mount's error: the host page builds and isn't overlaid.
func TestMountErrorStaysInTheMount(t *testing.T) {
	host, work := t.TempDir(), t.TempDir()
	writeFiles(t, host, map[string]string{
		"package.json":        `{"dependencies":{"react":"19.3.1","react-dom":"19.3.1","react-router":"7.18.5","react-refresh":"0.19.0"}}`,
		"src/pages/index.tsx": `export default function P() { return null }`,
	})
	writeFiles(t, work, map[string]string{
		"package.json":        `{"dependencies":{}}`,
		"src/pages/index.tsx": `import x from "left-pad"; export default function P() { return <div> }`,
	})
	r := New(host, t.TempDir(), nil)
	r.Mount("lb", work)
	b := r.ensure()
	if b.fatal != "" {
		t.Fatalf("host fatal: %s", b.fatal)
	}
	if b.mounts["lb"].Error == "" || b.mounts["lb"].Entry != "" {
		t.Fatalf("mount: %+v", b.mounts["lb"])
	}
	// Fixing it: a hot update that remounts only the mount
	writeFiles(t, work, map[string]string{"src/pages/index.tsx": `export default function P() { return null }`})
	r.mu.Lock()
	r.cur.sig = ""
	r.mu.Unlock()
	prev := r.cur
	next := r.ensure()
	u := diff(prev, next)
	if u == nil || u.Type != "update" || u.Boundaries == nil || len(u.Remount) != 1 || u.Remount[0] != "lb" {
		t.Fatalf("update %+v", u)
	}
	if next.mounts["lb"].Entry == "" {
		t.Fatalf("fixed mount has no entry: %+v", next.mounts["lb"])
	}
}

func TestScopeSelectors(t *testing.T) {
	for in, want := range map[string]string{
		":root":            ":scope",
		"html body .x":     ":scope body .x",
		".dark .card, a":   ":where(.dark) :scope .card, a",
		"[data-x='a,b'] p": "[data-x='a,b'] p",
	} {
		if got := scopeSelectors(in); got != want {
			t.Errorf("%q → %q, want %q", in, got, want)
		}
	}
}

// The host's @theme / @property / @keyframes are the ones in force: a mount carrying an older copy of a shared file
// (every panel ships its own tw-animate) must not override them, as later definitions win.
func TestHostGlobalsWinOverMounts(t *testing.T) {
	host, work := t.TempDir(), t.TempDir()
	writeFiles(t, host, map[string]string{
		"package.json":        `{"dependencies":{"react":"19.3.1","react-dom":"19.3.1","react-router":"7.18.5","react-refresh":"0.19.0"}}`,
		"src/index.css":       "@theme inline { --animate-in: enter 1s backwards; }\n@property --fm { syntax: \"*\"; inherits: false; }\n.h { color: red; }",
		"src/pages/index.tsx": `export default function P() { return null }`,
	})
	writeFiles(t, work, map[string]string{
		"package.json":        `{"dependencies":{}}`,
		"src/index.css":       "@theme inline { --animate-in: enter 1s none; --color-own: red; }\n@property --fm { syntax: \"*\"; inherits: false; initial-value: none; }",
		"src/pages/index.tsx": `export default function P() { return null }`,
	})
	r := New(host, t.TempDir(), nil)
	r.Mount("p", work)
	b := r.ensure()
	if b.fatal != "" {
		t.Fatalf("host fatal: %s", b.fatal)
	}
	if strings.LastIndex(b.css, "backwards") < strings.LastIndex(b.css, "enter 1s none") {
		t.Errorf("the mount's --animate-in comes last:\n%s", b.css)
	}
	if strings.LastIndex(b.css, "@property --fm { syntax: \"*\"; inherits: false; }") < strings.LastIndex(b.css, "initial-value: none") {
		t.Errorf("the mount's @property comes last:\n%s", b.css)
	}
	if !strings.Contains(b.css, "--color-own: red") {
		t.Error("a mount still adds its own tokens")
	}
	if strings.Count(b.css, ".h {") != 1 {
		t.Errorf("only the global at-rules are written again:\n%s", b.css)
	}
}
