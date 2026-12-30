package uisite

import (
	"fmt"
	"net/http/httptest"
	"testing"
	"time"
)

// Several builds in a row (a UI sync next to a panel's update) must not take away the modules of the first while a
// page told about it is still loading them.
func TestModulesOfABurstOfBuildsStay(t *testing.T) {
	host, panel := t.TempDir(), t.TempDir()
	writeFiles(t, host, map[string]string{
		"package.json":        `{"dependencies":{"react":"19.3.1","react-dom":"19.3.1","react-router":"7.18.5","react-refresh":"0.19.0"}}`,
		"src/index.css":       `:root { --a: 1; }`,
		"src/pages/index.tsx": `export default function P() { return null }`,
	})
	writeFiles(t, panel, map[string]string{
		"package.json":        `{}`,
		"src/pages/index.tsx": `export default function P() { return null }`,
	})
	r := New(host, t.TempDir(), nil)
	r.Mount("lb~board", panel)
	var urls []string
	for i := range 4 {
		writeFiles(t, panel, map[string]string{"src/cards.tsx": fmt.Sprintf("export const version = %d;", 10*i+i*i*i*100)})
		mi := r.ensure().mounts["lb~board"]
		if mi.Cards == "" {
			t.Fatalf("build %d: no cards: %+v", i, mi)
		}
		urls = append(urls, mi.Cards)
	}
	get := func(u string) int {
		w := httptest.NewRecorder()
		r.ServeModule(w, httptest.NewRequest("GET", u, nil))
		return w.Code
	}
	for i, u := range urls {
		if c := get(u); c != 200 {
			t.Errorf("build %d: %s = %d", i, u, c)
		}
	}
	// Later only the last replaced one is left
	r.mu.Lock()
	r.retire(time.Now().Add(2 * keepOldFor))
	r.mu.Unlock()
	for i, want := range []int{404, 404, 200, 200} {
		if c := get(urls[i]); c != want {
			t.Errorf("a while later, build %d = %d, want %d", i, c, want)
		}
	}
}
