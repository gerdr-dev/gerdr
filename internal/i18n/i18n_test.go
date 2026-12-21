package i18n

import (
	"net/http/httptest"
	"testing"
)

// A page is drawn in the requesting device's language: the UI's cookie first, then the browser's first language.
func TestForRequest(t *testing.T) {
	Set(EN)
	defer Set(ZH)
	for _, c := range []struct {
		cookie, accept string
		want           Locale
	}{
		{"", "", EN},
		{"", "zh-CN,zh;q=0.9,en;q=0.8", ZH},
		{"", "en-US,zh;q=0.9", EN},
		{"en", "zh-CN", EN},
		{"zh", "en-US", ZH},
		{"bogus", "zh-TW", ZH},
	} {
		r := httptest.NewRequest("GET", "/", nil)
		if c.cookie != "" {
			r.Header.Set("Cookie", "gerdr-lang="+c.cookie)
		}
		if c.accept != "" {
			r.Header.Set("Accept-Language", c.accept)
		}
		if got := ForRequest(r); got != c.want {
			t.Errorf("cookie %q accept %q: got %s, want %s", c.cookie, c.accept, got, c.want)
		}
	}
}
