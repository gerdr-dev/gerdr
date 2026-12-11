package work

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// A panel takes work through an intake; another panel's function lists the intakes and passes work to one.
func TestIntakes(t *testing.T) {
	r, _ := newProject(t, map[string]string{"t.ts": `
export async function pass(input, ctx) {
  const list = ctx.intakes.list()
  const got = await ctx.intakes.send('default/b:take', { text: 'look at https://x.test/v', from: { label: 'chat' } })
  let bad = ''
  await ctx.intakes.send('default/b:nope', { text: 'x' }).catch((e) => (bad = e.message))
  let empty = ''
  await ctx.intakes.send('default/b:take', {}).catch((e) => (empty = e.message))
  return { list, got, bad, empty }
}`})
	key, err := r.NewPanel("default", "b")
	if err != nil {
		t.Fatal(err)
	}
	bdir, err := r.Dir(key)
	if err != nil {
		t.Fatal(err)
	}
	write := func(rel, s string) {
		p := filepath.Join(bdir, filepath.FromSlash(rel))
		_ = os.MkdirAll(filepath.Dir(p), 0o755)
		if err := os.WriteFile(p, []byte(s), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	write("local/b.ts", `export function take(input, ctx) { return { summary: 'took it', input, caller: ctx.workspace.project } }`)
	write("intakes/take.json", `{ "name": "Take", "description": "anything to take", "fn": "b.take" }`)
	write("intakes/old.json", `{ "description": "switched off by the person", "fn": "b.take" }`)
	write("user/intakes/old.json", `{ "description": "switched off by the person", "fn": "b.take", "off": true }`)

	res, _, err := run(t, r, "t.pass", nil)
	if err != nil {
		t.Fatal(err)
	}
	m := res.(map[string]any)
	list := m["list"].([]any)
	if len(list) != 1 || list[0].(map[string]any)["key"] != "default/b:take" || list[0].(map[string]any)["name"] != "Take" {
		t.Fatalf("list = %v (the switched-off one must be left out)", list)
	}
	got := m["got"].(map[string]any)
	in := got["input"].(map[string]any)
	from := in["from"].(map[string]any)
	if got["summary"] != "took it" || got["caller"] != "default/b" || in["intake"] != "default/b:take" ||
		from["panel"] != "default" || from["label"] != "chat" || in["text"] != "look at https://x.test/v" {
		t.Fatalf("send = %v", got)
	}
	if !strings.Contains(m["bad"].(string), "default/b:nope") {
		t.Fatalf("unknown intake: %q", m["bad"])
	}
	if m["empty"] == "" {
		t.Fatal("handing over nothing should fail")
	}

	// A function bot's + runs its open function with the intake's key
	write("local/b.ts", `export function take(input, ctx) { return { summary: 'took it', input, caller: ctx.workspace.project } }
export function open(input) { return { session: 'opened ' + input.intake } }`)
	write("intakes/take.json", `{ "name": "Take", "description": "anything to take", "fn": "b.take", "open": "b.open" }`)
	opened, err := r.OpenBot(t.Context(), "default/b:take")
	if err != nil || opened.(map[string]any)["session"] != "opened default/b:take" {
		t.Fatalf("open = %v, %v", opened, err)
	}

	// A function bot's main conversation comes from its function ("main": a function name)
	write("local/b.ts", `export function take(input, ctx) { return { summary: 'took it', input, caller: ctx.workspace.project } }
export function open(input) { return { session: 'opened ' + input.intake } }
export function main() { return { main: 'm9' } }`)
	write("intakes/take.json", `{ "name": "Take", "description": "anything to take", "fn": "b.take", "open": "b.open", "main": "b.main" }`)
	r.Host = &fakeHost{list: []map[string]any{}}
	if id, err := r.MainBotChat(t.Context(), "default/b:take"); err != nil || id != "m9" {
		t.Fatalf("main fn: %q %v", id, err)
	}
	r.Host = nil

	// The gear is the bot's: panel, bot or none; anything else breaks the file
	write("intakes/take.json", `{ "name": "Take", "description": "anything to take", "fn": "b.take", "settings": "panel" }`)
	if l, _ := r.Intakes(); len(l) != 1 || l[0].Settings != "panel" {
		t.Fatalf("settings: %+v", l)
	}
	write("intakes/take.json", `{ "name": "Take", "description": "anything to take", "fn": "b.take", "settings": "page" }`)
	if _, errs := r.Intakes(); errs["default/b"] == nil {
		t.Fatal("a wrong settings value went through")
	}
	write("intakes/take.json", `{ "name": "Take", "description": "anything to take", "fn": "b.take" }`)

	// A broken file is an error for its panel, the other panels still listed
	write("intakes/broken.json", `{ "fn": "b.take" }`)
	list2, errs := r.Intakes()
	if len(list2) != 0 || errs["default/b"] == nil {
		t.Fatalf("broken: list %v errs %v", list2, errs)
	}
}

func TestSplitIntakeKey(t *testing.T) {
	for in, want := range map[string][2]string{"default/content:collect": {"default/content", "collect"}, "lb:x": {"lb", "x"}} {
		p, id, ok := SplitIntakeKey(in)
		if !ok || p != want[0] || id != want[1] {
			t.Fatalf("%s → %s %s %v", in, p, id, ok)
		}
	}
	for _, bad := range []string{"", ":x", "a:", "nocolon"} {
		if _, _, ok := SplitIntakeKey(bad); ok {
			t.Fatalf("%q should not split", bad)
		}
	}
}
