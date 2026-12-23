package chromeext

import (
	"encoding/json"
	"testing"
)

func TestCapPostData(t *testing.T) {
	for _, c := range []struct {
		method string
		params any
		want   string
	}{
		{"Network.enable", nil, `{"maxPostDataSize":65536}`},
		{"Network.enable", json.RawMessage(`null`), `{"maxPostDataSize":65536}`},
		{"Network.enable", json.RawMessage(`{"maxPostDataSize":0}`), `{"maxPostDataSize":65536}`}, // 0 is no limit
		{"Network.enable", json.RawMessage(`{"maxPostDataSize":99999999}`), `{"maxPostDataSize":65536}`},
		{"Network.enable", json.RawMessage(`{"maxPostDataSize":10,"maxTotalBufferSize":5}`), `{"maxPostDataSize":10,"maxTotalBufferSize":5}`},
		{"Network.enable", map[string]any{"maxTotalBufferSize": 5}, `{"maxPostDataSize":65536,"maxTotalBufferSize":5}`},
		{"Page.enable", json.RawMessage(`{"a":1}`), `{"a":1}`},
		{"Page.enable", nil, `null`},
	} {
		got, _ := json.Marshal(CapPostData(c.method, c.params))
		if string(got) != c.want {
			t.Errorf("%s %v: %s, want %s", c.method, c.params, got, c.want)
		}
	}
}
