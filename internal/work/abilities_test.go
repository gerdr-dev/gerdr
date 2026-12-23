package work

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestFile(t *testing.T) {
	got := make(chan string, 1)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		b, _ := io.ReadAll(r.Body)
		if r.ContentLength != int64(len(b)) {
			t.Errorf("content length %d for %d bytes", r.ContentLength, len(b))
		}
		got <- string(b)
	}))
	defer srv.Close()
	r, _ := newProject(t, map[string]string{"x.ts": `
export async function send(i: any, ctx: any) {
  const f = ctx.file(i.path)
  await fetch(i.url, { method: 'PUT', body: f })
  const back = await fetch('file://' + i.path)
  const none = await fetch('file://' + i.path + '.no')
  return { ...f, back: await back.text(), length: back.headers.get('content-length'), none: none.status }
}
export async function json(i: any, ctx: any) { await fetch(i.url, { method: 'POST', body: { path: i.path, sha256: 'x' } }) }`})
	p := filepath.Join(t.TempDir(), "a.png")
	body := "\x89PNG\x00\xff not text"
	if err := os.WriteFile(p, []byte(body), 0o644); err != nil {
		t.Fatal(err)
	}
	out, _ := mustRun(t, r, "x.send", map[string]any{"path": p, "url": srv.URL})
	m := out.(map[string]any)
	if <-got != body {
		t.Fatal("the file's bytes changed on the way")
	}
	if m["type"] != "image/png" || m["name"] != "a.png" || m["length"] != "15" || m["none"] != 404.0 || len(m["sha256"].(string)) != 64 {
		t.Fatalf("%v", m)
	}
	// An object that only looks like one is JSON, not a file to send
	mustRun(t, r, "x.json", map[string]any{"path": p, "url": srv.URL})
	if s := <-got; !strings.HasPrefix(s, "{") {
		t.Fatalf("sent %q", s)
	}
}

func TestWriteCreate(t *testing.T) {
	r, dir := newProject(t, map[string]string{"x.ts": `
export function lock(i: any, ctx: any) {
  try { ctx.fs.write('user/lock', i.by, { create: true }); return 'got it' } catch (e: any) { return e.code + ' ' + (e instanceof Error) }
}
export function old(i: any, ctx: any) { try { ctx.fs.write('user/lock', 'x', { etag: 'other' }) } catch (e: any) { return e.code } }`})
	for i, want := range []string{"got it", "PRECONDITION true"} {
		if out, _ := mustRun(t, r, "x.lock", map[string]any{"by": string(rune('a' + i))}); out != want {
			t.Fatalf("run %d: %v", i, out)
		}
	}
	if out, _ := mustRun(t, r, "x.old", nil); out != "PRECONDITION" {
		t.Fatalf("%v", out)
	}
	if b, _ := os.ReadFile(filepath.Join(dir, "user/lock")); string(b) != "a" {
		t.Fatalf("the first run's file was replaced: %q", b)
	}
}

func TestLLM(t *testing.T) {
	r, _ := newProject(t, map[string]string{"x.ts": `
export const ask = (i: any, ctx: any) => ctx.llm(i)
export const none = async (_: any, ctx: any) => ctx.llm({ system: 's' }).catch((e: any) => e.message)`})
	var q LLMQuestion
	r.LLM = func(_ context.Context, _ string, x LLMQuestion) (map[string]any, error) {
		q = x
		return map[string]any{"text": "hi", "sources": []any{}}, nil
	}
	if out, _ := mustRun(t, r, "x.ask", "how"); out != "hi" || q.Prompt != "how" {
		t.Fatalf("%v %+v", out, q)
	}
	out, _ := mustRun(t, r, "x.ask", map[string]any{"prompt": "p", "system": "s", "agent": "codex", "web_search": true})
	if m, ok := out.(map[string]any); !ok || m["text"] != "hi" || !q.WebSearch || q.Agent != "codex" || q.System != "s" {
		t.Fatalf("%v %+v", out, q)
	}
	if out, _ := mustRun(t, r, "x.none", nil); !strings.Contains(out.(string), "needs a prompt") {
		t.Fatalf("%v", out)
	}
}

type fakeBrowser struct {
	opened []BrowserOpen
	closed []bool
}

func (f *fakeBrowser) Open(_ context.Context, _, _ string, o BrowserOpen) (BrowserPage, error) {
	f.opened = append(f.opened, o)
	return &fakePage{f}, nil
}
func (f *fakeBrowser) Chrome() []map[string]any { return []map[string]any{{"id": "c1"}} }
func (f *fakeBrowser) Profiles(string) []string { return []string{"shop"} }

type fakePage struct{ f *fakeBrowser }

func (p *fakePage) ID() int     { return 7 }
func (p *fakePage) URL() string { return "https://a.example/" }
func (p *fakePage) Act(_ context.Context, action string, args json.RawMessage) (map[string]any, error) {
	return map[string]any{"text": action + string(args)}, nil
}
func (p *fakePage) CDP(_ context.Context, method string, _ json.RawMessage) (json.RawMessage, error) {
	return json.RawMessage(`{"m":"` + method + `"}`), nil
}
func (p *fakePage) Eval(context.Context, string) (json.RawMessage, error) {
	return json.RawMessage(`[1,null]`), nil
}
func (p *fakePage) Listen(string) {}
func (p *fakePage) Responses(context.Context, string, int, time.Duration) ([]map[string]any, error) {
	return []map[string]any{{"url": "u", "status": 200, "text": `{"a":[1]}`}, {"url": "u", "status": 200, "text": `{broken`}}, nil
}
func (p *fakePage) Show()           {}
func (p *fakePage) Close(keep bool) { p.f.closed = append(p.f.closed, keep) }

func TestBrowser(t *testing.T) {
	r, _ := newProject(t, map[string]string{"x.ts": `
export async function go(_: any, ctx: any) {
  const p = await ctx.browser.open({ url: 'https://a.example', profile: 'shop' })
  p.listen('/api')
  const [a, b] = await p.responses('/api')
  const out = [(await p.act('click', { target: 'e1' })).text, (await p.cdp('X.y')).m, await p.eval('1'), a.json.a, b.json === undefined, p.url()]
  await p.close(); await p.close()
  const after = await p.eval('1').catch((e: any) => e.message)
  return [...out, after, ctx.browser.chrome()[0].id, ctx.browser.profiles()]
}
export async function fails(_: any, ctx: any) {
  await ctx.browser.open({ url: 'https://a.example', chrome: true })
  const kept = await ctx.browser.open({ url: 'https://a.example', chrome: 'id' }); kept.keep()
  throw Error('no')
}`})
	f := &fakeBrowser{}
	r.Browser = f
	out, _ := mustRun(t, r, "x.go", nil)
	b, _ := json.Marshal(out)
	if want := `["click{\"target\":\"e1\"}","X.y",[1,null],[1],true,"https://a.example/","this page was closed: open it again","c1",["shop"]]`; string(b) != want {
		t.Fatalf("%s", b)
	}
	if len(f.closed) != 1 || f.closed[0] || f.opened[0].Profile != "shop" {
		t.Fatalf("closed %v opened %+v", f.closed, f.opened)
	}
	f.closed = nil
	if _, _, err := run(t, r, "x.fails", nil); err == nil {
		t.Fatal("should fail")
	}
	// A run that fails leaves no page behind but the one it said to keep
	if len(f.closed) != 2 || f.closed[0] || !f.closed[1] || f.opened[1].Chrome != "*" || f.opened[2].Chrome != "id" {
		t.Fatalf("closed %v opened %+v", f.closed, f.opened)
	}
}
