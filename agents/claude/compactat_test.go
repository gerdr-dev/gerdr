package claude

import "testing"

func TestCompactAt(t *testing.T) {
	for _, c := range []struct {
		raw     string
		at, set int
		ok      bool
	}{
		// As claude 2.1.358 answered with autoCompactWindow 800000 in settings.json
		{`{"maxTokens":800000,"autocompactSource":"settings","autoCompactThreshold":767000,"isAutoCompactEnabled":true}`, 767000, 800000, true},
		{`{"maxTokens":1000000,"autocompactSource":"auto","autoCompactThreshold":967000,"isAutoCompactEnabled":true}`, 967000, 0, true},
		{`{"maxTokens":1000000,"isAutoCompactEnabled":false}`, 0, 0, true},
		{`{"totalTokens":5}`, 0, 0, false},
	} {
		if at, set, ok := compactAt([]byte(c.raw)); at != c.at || set != c.set || ok != c.ok {
			t.Errorf("%s: got %d %d %v", c.raw, at, set, ok)
		}
	}
}
