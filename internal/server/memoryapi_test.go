package server

import (
	"testing"

	"github.com/gerdr-dev/gerdr/internal/memstore"
)

// Two projects' Superagent boards must be told apart; a name used once is left alone.
func TestDisambiguate(t *testing.T) {
	roots := []memstore.LayerRoot{
		{Key: "default/superagent", Name: "Superagent"},
		{Key: "lb/superagent", Name: "Superagent"},
		{Key: "lb/content", Name: "Content"},
	}
	disambiguate(roots, map[string]string{"default": "default", "lb": "Longbridge"})
	want := []string{"Superagent · default", "Superagent · Longbridge", "Content"}
	for i, w := range want {
		if roots[i].Name != w {
			t.Errorf("%s: got %q, want %q", roots[i].Key, roots[i].Name, w)
		}
	}
}
