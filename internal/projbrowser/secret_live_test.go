package projbrowser

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/gerdr-dev/gerdr/internal/chromeext"
)

// TestLiveSecret: a key goes from one page to another, and no result or error on the way has it.
func TestLiveSecret(t *testing.T) {
	if os.Getenv("GERDR_LIVE_BROWSER") == "" {
		t.Skip("set GERDR_LIVE_BROWSER=1")
	}
	const key = "8f742231b10e8888abcd99yyyzzz85a5"
	page := func(body string) *httptest.Server {
		s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
			fmt.Fprint(w, "<!doctype html><meta charset=utf-8><body style='background:#fff;font:16px sans-serif'>"+body)
		}))
		t.Cleanup(s.Close)
		return s
	}
	from := page(`<input id=k aria-label=secret value="••••••••" style="width:400px"><button id=show onclick="setTimeout(()=>k.value='` + key + `',300)">Show</button>
<button id=c1 onclick="navigator.clipboard.writeText('` + key + `')">Copy one</button>
<button id=c2 onclick="const t=document.createElement('textarea');t.value='` + key + `';document.body.append(t);t.select();document.execCommand('copy');t.remove()">Copy two</button>`)
	to := page(`<input id=v type=password aria-label=v2><p id=out></p><button onclick="out.textContent=v.value">Save</button>`)
	b := chromeext.New(nil)
	m := New(t.TempDir(), b, nil)
	defer m.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()
	var id int
	try := func(action string, a chromeext.ActArgs) (*chromeext.ActResult, error) {
		t.Helper()
		a.Owner = "test"
		res, err := b.Act(ctx, id, action, a)
		out := fmt.Sprint(err)
		if err == nil {
			out = res.Text
		}
		if strings.Contains(out, key) {
			t.Errorf("%s shows a secret: %s", action, out)
		}
		return res, err
	}
	act := func(action string, a chromeext.ActArgs) *chromeext.ActResult {
		t.Helper()
		res, err := try(action, a)
		if err != nil {
			t.Fatal(action, err)
		}
		return res
	}
	open := func(u string) {
		var err error
		if id, err = m.Open(ctx, "test", u, 800, 600); err != nil {
			t.Fatal(err)
		}
		act("wait", chromeext.ActArgs{Load: true, Timeout: 20000})
	}
	ref := func(name string) string {
		t.Helper()
		for _, l := range strings.Split(act("snapshot", chromeext.ActArgs{}).Text, "\n") {
			if strings.Contains(l, `"`+name+`"`) {
				return l[strings.Index(l, "[")+1 : strings.Index(l, "]")]
			}
		}
		t.Fatal("no ", name)
		return ""
	}
	host := func(s *httptest.Server) string { u, _ := url.Parse(s.URL); return u.Host }

	open(from.URL)
	where := []string{host(to)}
	if _, err := try("secret_copy", chromeext.ActArgs{Target: ref("secret"), Name: "a", For: where}); err == nil {
		t.Error("copied the dots")
	}
	act("secret_copy", chromeext.ActArgs{Target: ref("Copy one"), Name: "one", For: where, ByButton: true})
	act("secret_copy", chromeext.ActArgs{Target: ref("Copy two"), Name: "two", For: where, ByButton: true})
	t.Log(act("secret_copy", chromeext.ActArgs{Target: ref("secret"), Name: "a", For: where, Reveal: ref("Show")}).Text)
	act("snapshot", chromeext.ActArgs{})
	if _, err := try("fill", chromeext.ActArgs{Target: ref("secret"), Value: ptr("{{secret:a}}")}); err == nil {
		t.Error("filled in on a site that wasn't named")
	}

	open(to.URL)
	for _, n := range []string{"one", "two", "a"} {
		t.Log(act("fill", chromeext.ActArgs{Target: ref("v2"), Value: ptr("{{secret:" + n + "}}")}).Text)
		// asked of the page, so the answer doesn't show it
		if got := act("eval", chromeext.ActArgs{Expr: "v.value === '" + key + "'"}).Text; got != "true" {
			t.Fatal(n, " arrived as something else")
		}
	}
	act("click", chromeext.ActArgs{Target: ref("Save")})
	act("text", chromeext.ActArgs{})
	act("eval", chromeext.ActArgs{Expr: "document.body.innerHTML + v.value"})
	if _, err := try("eval", chromeext.ActArgs{Expr: "(() => { throw new Error(v.value) })()"}); err == nil {
		t.Error("no error")
	}
}

func ptr(s string) *string { return &s }
