package work

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	ev "github.com/gerdr-dev/gerdr/internal/events"
)

func writeTrigger(t *testing.T, dir, id, body string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Join(dir, TriggersDir), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, TriggersDir, id+".json"), []byte(body), 0o644); err != nil {
		t.Fatal(err)
	}
}

func TestParseTriggers(t *testing.T) {
	for _, c := range []struct{ body, err string }{
		{`{"on":"gitlab/mr.*","fn":"w.on"}`, ""},
		{`{"on":"mr.note","key":"g/*","prompt":"look"}`, ""},
		{`{"on":"gitlab/mr.*","fn":"w.on","prompt":"x"}`, "有且只有一个"},
		{`{"fn":"w.on"}`, "要写 on"},
		{`{"on":"a/b/c","fn":"w.on"}`, "one /"},
		{`{"on":`, "格式不对"},
	} {
		dir := t.TempDir()
		writeTrigger(t, dir, "a", c.body)
		_, err := ParseTriggers(dir)
		if c.err == "" && err != nil || c.err != "" && (err == nil || !strings.Contains(err.Error(), c.err)) {
			t.Errorf("%s: err %v, want %q", c.body, err, c.err)
		}
	}
}

// An event reaches a matching trigger's function with { event, trigger }; one emitted from inside a trigger run is
// one level deeper, and a trigger feeding itself stops after MaxDepth instead of looping forever.
func TestTriggersRunAndStopLoops(t *testing.T) {
	r, dir := newProject(t, map[string]string{
		"w.ts": `export async function on(input: any, ctx: any) {
  ctx.fs.write("data/last.json", JSON.stringify(input));
  if (input.event.kind === "mr.note") ctx.events.emit({ source: "gitlab", kind: "mr.echo", key: input.event.key });
  return input.event.depth ?? 0;
}`,
	})
	bus, err := ev.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	r.Events = bus
	bus.OnEvent(r.DispatchEvent)
	writeTrigger(t, dir, "mr", `{"on":"gitlab/mr.*","key":"g/r!*","fn":"w.on"}`)
	writeTrigger(t, dir, "other", `{"on":"ci/*","fn":"w.on"}`)
	if _, _, err := bus.Emit(ev.Event{ID: "n1", Source: "gitlab", Kind: "mr.note", Key: "g/r!1", Title: "a note"}); err != nil {
		t.Fatal(err)
	}
	// mr.note runs (depth 0) and emits mr.echo (depth 1), which runs and emits nothing (only notes echo)
	var mr TriggerInfo
	for i := 0; i < 300; i++ {
		l, err := r.Triggers("")
		if err != nil {
			t.Fatal(err)
		}
		for _, x := range l {
			if x.ID == "mr" {
				mr = x
			}
			if x.ID == "other" && x.Runs != 0 {
				t.Fatal("ci/* should not have run")
			}
		}
		if mr.Runs == 2 {
			break
		}
		time.Sleep(20 * time.Millisecond)
	}
	if mr.Runs != 2 || mr.Last == nil || !mr.Last.OK || mr.Last.Result != "1" {
		t.Fatalf("mr trigger: runs %d last %+v", mr.Runs, mr.Last)
	}
	b, _ := os.ReadFile(filepath.Join(dir, "data", "last.json"))
	if !strings.Contains(string(b), `"trigger":"mr"`) || !strings.Contains(string(b), `"kind":"mr.echo"`) {
		t.Errorf("input was %s", b)
	}

	// A trigger that re-emits what it gets: bounded by depth
	writeTrigger(t, dir, "loop", `{"on":"loop/*","fn":"w.loop"}`)
	os.WriteFile(filepath.Join(dir, "local", "w.ts"), []byte(`export async function on() {}
export async function loop(input: any, ctx: any) { ctx.events.emit({ source: "loop", kind: "again" }) }`), 0o644)
	bus.Emit(ev.Event{Source: "loop", Kind: "start"})
	time.Sleep(time.Second)
	l, _ := r.Triggers("")
	for _, x := range l {
		if x.ID == "loop" && x.Runs != ev.MaxDepth+1 {
			t.Errorf("loop trigger ran %d times, want %d", x.Runs, ev.MaxDepth+1)
		}
	}
}

// ctx.events.reply answers through the event's own address: its reply kind and data, plus the text.
func TestEventsReplyAndCatalog(t *testing.T) {
	r, _ := newProject(t, map[string]string{
		"w.ts": `export async function answer(input: any, ctx: any) {
  const e = ctx.events.list({ on: "slack/dm" })[0];
  ctx.events.reply(e, "got it", { extra: 1 });
  try { ctx.events.reply({ source: "x", kind: "y" }, "no"); return "no throw" } catch (err) {}
  return ctx.events.catalog().map((c: any) => c.on);
}`,
	})
	bus, _ := ev.Open(t.TempDir())
	bus.Declared = func() []ev.Source { return []ev.Source{{On: "slack/dm", CanReply: true}} }
	r.Events = bus
	bus.Emit(ev.Event{ID: "m1", Source: "slack", Kind: "dm", Key: "D1", Reply: &ev.Reply{Kind: "slack.send", Data: []byte(`{"channel":"D1","threadTs":"1.1"}`)}})
	res, _, err := run(t, r, "w.answer", nil)
	if err != nil {
		t.Fatal(err)
	}
	if l, ok := res.([]any); !ok || len(l) != 1 || l[0] != "slack/dm" {
		t.Fatalf("catalog from a function: %#v", res)
	}
	got, _ := bus.List(ev.Query{On: "*/slack.send"})
	if len(got) != 1 {
		t.Fatalf("replies: %+v", got)
	}
	x := got[0]
	if x.Source != "default" || x.Key != "D1" || string(x.Data) != `{"channel":"D1","extra":1,"text":"got it","threadTs":"1.1"}` {
		t.Errorf("reply %+v data %s", x, x.Data)
	}
}

// ctx.events.reply with { wait } holds the run until the add-on delivering it answers (events/receipts.go): its
// receipt comes back with the result; with nobody that answers, at once with state none.
func TestEventsReplyWaitsForReceipt(t *testing.T) {
	r, _ := newProject(t, map[string]string{
		"w.ts": `export async function answer(input: any, ctx: any) {
  const e = ctx.events.list({ on: "slack/dm" })[0];
  const out = ctx.events.reply(e, input.text, {}, { wait: 2000 });
  return { ...out.receipt, later: ctx.events.receipt(out.event.id).state };
}`,
	})
	bus, _ := ev.Open(t.TempDir())
	r.Events = bus
	// A stand-in for an add-on with "receipts": true taking slack.send (server/eventsapi.go does this for real)
	answers := true
	bus.OnEvent(func(e ev.Event) {
		if e.Kind != "slack.send" || !answers {
			return
		}
		bus.Expect(e.ID, []string{"slack"})
		go func() {
			time.Sleep(30 * time.Millisecond)
			errText := ""
			if strings.Contains(e.Text, "bad") {
				errText = "channel_not_found"
			}
			bus.Handled(e.ID, "slack", errText, []byte(`{"ts":"9.9"}`))
		}()
	})
	bus.Emit(ev.Event{ID: "m1", Source: "slack", Kind: "dm", Key: "D1", Reply: &ev.Reply{Kind: "slack.send", Data: []byte(`{"channel":"D1"}`)}})
	for _, c := range []struct {
		text, want, err string
		answers         bool
	}{{"ok", "done", "", true}, {"bad", "failed", "channel_not_found", true}, {"ok", "none", "", false}} {
		answers = c.answers
		res, _, err := run(t, r, "w.answer", map[string]any{"text": c.text})
		if err != nil {
			t.Fatal(err)
		}
		m, _ := res.(map[string]any)
		if m["state"] != c.want || (c.err != "" && m["error"] != c.err) || (c.want != "none" && m["later"] != c.want) {
			t.Errorf("%s: receipt %#v", c.text, m)
		}
		if c.want == "done" {
			if d, _ := m["data"].(map[string]any); d["ts"] != "9.9" {
				t.Errorf("receipt data: %#v", m["data"])
			}
		}
	}
}

// A trigger waiting for a state runs once when its condition holds (at once if it already does), not again while
// it keeps holding; again after it stopped holding, or after the file changed.
func TestStateTriggers(t *testing.T) {
	r, dir := newProject(t, map[string]string{"w.ts": `export async function on(input: any, ctx: any) {
  ctx.fs.write("data/last.json", JSON.stringify(input));
  return input.state.reviews;
}`})
	writeTrigger(t, dir, "mr", `{"source":"gitlab","key":"h/g/r!1","until":"reviews > 0 || state != 'opened'","fn":"w.on"}`)
	writeTrigger(t, dir, "quiet", `{"source":"gitlab","key":"h/g/r!1","until":"reviews > 0","fn":"w.on","off":true}`)
	writeTrigger(t, dir, "ev", `{"on":"gitlab/*","fn":"w.on"}`)
	if w := r.StateWaits(); len(w) != 1 || w[0].ID != "mr" || w[0].Until == "" {
		t.Fatalf("waits %+v", w)
	}
	runs := func() int {
		l, _ := r.Triggers("")
		for _, x := range l {
			if x.ID == "mr" {
				return x.Runs
			}
		}
		return -1
	}
	waitRuns := func(n int) {
		t.Helper()
		for i := 0; i < 200 && runs() != n; i++ {
			time.Sleep(20 * time.Millisecond)
		}
		if runs() != n {
			t.Fatalf("runs %d, want %d", runs(), n)
		}
	}
	st := func(reviews float64) StateNow {
		return StateNow{State: map[string]any{"state": "opened", "reviews": reviews}, Detail: "d", At: time.Now().UnixMilli()}
	}
	r.DispatchState("gitlab", "h/g/r!1", st(0))
	time.Sleep(100 * time.Millisecond)
	waitRuns(0)
	r.DispatchState("gitlab", "h/g/r!1", st(1))
	waitRuns(1)
	r.DispatchState("gitlab", "h/g/r!1", st(2)) // still holds: spent
	time.Sleep(100 * time.Millisecond)
	waitRuns(1)
	b, _ := os.ReadFile(filepath.Join(dir, "data", "last.json"))
	if !strings.Contains(string(b), `"reviews":1`) || !strings.Contains(string(b), `"until":"reviews > 0 || state != 'opened'"`) {
		t.Errorf("input %s", b)
	}
	r.DispatchState("gitlab", "h/g/r!1", st(0))
	r.DispatchState("gitlab", "h/g/r!1", st(3)) // held, stopped, holds again
	waitRuns(2)
	// A new definition (the waiter's next expectation) on a state already true: runs at once
	writeTrigger(t, dir, "mr", `{"source":"gitlab","key":"h/g/r!1","until":"reviews > 1","fn":"w.on"}`)
	future := time.Now().Add(2 * time.Second)
	_ = os.Chtimes(filepath.Join(dir, "triggers", "mr.json"), future, future)
	r.DispatchState("gitlab", "h/g/r!1", st(3))
	waitRuns(3)
	if errs := r.DispatchState("gitlab", "h/g/r!1", StateNow{State: map[string]any{"x": 1.0}}); len(errs) != 1 {
		t.Errorf("a condition on fields the state lacks: %v", errs)
	}
	// Badly written ones are refused with the folder, like any broken trigger
	if err := (&Trigger{Source: "gitlab", Key: "h/*", Until: "a", Fn: "w.on"}).check(); err == nil {
		t.Error("a key pattern was taken")
	}
	if err := (&Trigger{Source: "gitlab", Key: "h/1", Until: "a ==", Fn: "w.on"}).check(); err == nil {
		t.Error("a broken until was taken")
	}
	for _, c := range []struct {
		rel  string
		want bool
	}{{"triggers/a.json", true}, {"user/triggers/b.json", true}, {"user/triggers", true}, {"data/x.json", false}, {"triggersx/a", false}} {
		if TriggersPath(c.rel) != c.want {
			t.Errorf("TriggersPath(%q) != %v", c.rel, c.want)
		}
	}
}

// A panel's conversation changing status reaches its "gerdr/session.*" triggers; a burst while one run is queued or
// running folds into one more run, not a run per change.
func TestDispatchSessionFolds(t *testing.T) {
	r, dir := newProject(t, map[string]string{
		"w.ts": `export async function on(input: any, ctx: any) {
  await ctx.sleep(300);
  return input.event.kind;
}`,
	})
	writeTrigger(t, dir, "s", `{"on":"gerdr/session.*","fn":"w.on"}`)
	writeTrigger(t, dir, "other", `{"on":"gitlab/*","fn":"w.on"}`)
	for i, st := range []string{"running", "waiting", "running", "idle", "running", "idle"} {
		r.DispatchSession("", ev.Event{ID: fmt.Sprint(i), Source: SessionSource, Kind: "session." + st, Key: "s1"})
		time.Sleep(20 * time.Millisecond)
	}
	var s, other TriggerInfo
	for i := 0; i < 100; i++ {
		l, _ := r.Triggers("")
		for _, x := range l {
			if x.ID == "s" {
				s = x
			} else {
				other = x
			}
		}
		if s.Runs >= 2 {
			break
		}
		time.Sleep(20 * time.Millisecond)
	}
	time.Sleep(500 * time.Millisecond)
	l, _ := r.Triggers("")
	for _, x := range l {
		if x.ID == "s" {
			s = x
		}
	}
	if s.Runs != 2 || s.Last == nil || !s.Last.OK {
		t.Fatalf("want 2 runs (one, then the rest folded), got %d %+v", s.Runs, s.Last)
	}
	if other.Runs != 0 {
		t.Fatal("gitlab/* ran for a session change")
	}
}
