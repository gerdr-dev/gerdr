package server

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/gorilla/websocket"
)

func TestCutParts(t *testing.T) {
	s := strings.Repeat("a中😀", 50)
	for n := 4; n < 12; n++ {
		got := cutParts([]byte(s), n)
		for _, p := range got {
			if len(p) > n || p == "" || strings.ToValidUTF8(p, "") != p {
				t.Fatalf("n=%d: piece %q", n, p)
			}
		}
		if strings.Join(got, "") != s {
			t.Fatalf("n=%d: pieces don't add up", n)
		}
	}
}

// A long message reaches a page that asked for parts in pieces, and everyone else whole.
func TestWSParts(t *testing.T) {
	console, ch, _ := hostPair(t)
	cs := httptest.NewServer(ch)
	defer cs.Close()
	want := strings.Repeat("长消息<&>\"", 40<<10)
	for _, q := range []string{"", "?parts=1"} {
		conn, _, err := websocket.DefaultDialer.Dial("ws"+strings.TrimPrefix(cs.URL, "http")+"/ws"+q, http.Header{"Authorization": {"Bearer " + console.Token}})
		if err != nil {
			t.Fatal(err)
		}
		time.Sleep(100 * time.Millisecond)
		console.Hub.Broadcast("long", want)
		_ = conn.SetReadDeadline(time.Now().Add(10 * time.Second))
		whole, pieces := "", 0
		for found := false; !found; {
			_, raw, err := conn.ReadMessage()
			if err != nil {
				t.Fatal(err)
			}
			var p struct {
				T, S string
				End  bool
			}
			if json.Unmarshal(raw, &p) == nil && p.T == "part" {
				if len(p.S) > wsPart {
					t.Fatalf("a piece of %d", len(p.S))
				}
				whole, pieces = whole+p.S, pieces+1
				if !p.End {
					continue
				}
				raw = []byte(whole)
			}
			var batch []struct {
				T    string
				Data any
			}
			_ = json.Unmarshal(raw, &batch)
			for _, m := range batch {
				found = found || m.T == "long" && m.Data == want
			}
		}
		if (q != "") != (pieces > 1) {
			t.Fatalf("%q: %d pieces", q, pieces)
		}
		conn.Close()
	}
}
