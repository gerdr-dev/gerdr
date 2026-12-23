package projbrowser

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"testing"
	"time"

	"github.com/gerdr-dev/gerdr/internal/chromeext"
)

// Two browsers of one project don't share cookies, and a page's own requests are kept with their bodies:
// GERDR_LIVE_BROWSER=1 go test ./internal/projbrowser -run LiveCapture -v
func TestLiveCapture(t *testing.T) {
	if os.Getenv("GERDR_LIVE_BROWSER") == "" {
		t.Skip("set GERDR_LIVE_BROWSER=1")
	}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/api/list" {
			w.Header().Set("Content-Type", "application/json")
			fmt.Fprint(w, `{"items":["一",2]}`)
			return
		}
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		fmt.Fprint(w, `<script>addEventListener('beforeunload', e => e.preventDefault()); fetch('/api/list?p=1')</script>hello`)
	}))
	defer srv.Close()
	b := chromeext.New(nil)
	m := New(t.TempDir(), b, nil)
	defer m.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()
	for _, key := range []string{"p", Key("p", "shop")} {
		id, err := m.Open(ctx, key, "about:blank", 0, 0)
		if err != nil {
			t.Fatal(err)
		}
		c, err := b.Capture(id)
		if err != nil {
			t.Fatal(err)
		}
		c.Listen("/api/list")
		for n := 1; n <= 2; n++ { // the second load leaves a page that asks "leave this site?"
			if _, err := b.Act(ctx, id, "goto", chromeext.ActArgs{URL: srv.URL + fmt.Sprint("/?", n)}); err != nil {
				t.Fatal(err)
			}
			got, err := c.Responses(ctx, "/api/list", n, 10*time.Second)
			if err != nil || got[n-1].Text != `{"items":["一",2]}` || got[n-1].Status != 200 {
				t.Fatalf("%v %v", got, err)
			}
			if _, err := b.Act(ctx, id, "click", chromeext.ActArgs{Target: "20,20"}); err != nil { // the question needs a click first
				t.Fatal(err)
			}
		}
		v, err := b.Eval(ctx, id, "(() => { const had = document.cookie; document.cookie = 'who=me'; return had })()")
		if err != nil || string(v) != `""` {
			t.Fatalf("%s's browser started with cookies: %s %v", key, v, err)
		}
		c.Close()
		b.Close(id, false)
	}
	if got := m.Profiles("p"); len(got) != 1 || got[0] != "shop" {
		t.Fatalf("profiles %v", got)
	}
}
