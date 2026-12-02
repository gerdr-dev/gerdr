package native

import "testing"

func TestSmallFor(t *testing.T) {
	cfg := Config{Providers: []Provider{
		{ID: "c", API: "anthropic", BaseURL: "x", Models: []Model{{ID: "claude-opus-5-5"}, {ID: "claude-sonnet-5-5"}, {ID: "claude-fable-5-2"}}},
		{ID: "o", BaseURL: "x", Models: []Model{{ID: "gpt-6.1-sol"}, {ID: "gpt-6.1-mini"}, {ID: "deepseek-v4.1-flash"}, {ID: "glm-5"}}},
		{ID: "h", API: "anthropic", BaseURL: "x", Models: []Model{{ID: "claude-haiku-4-5"}}},
	}}
	for in, want := range map[string]string{
		"c/claude-opus-5-5":     "c/claude-sonnet-5-5", // Haiku is on another provider
		"c/claude-fable-5-2":    "c/claude-sonnet-5-5",
		"c/claude-sonnet-5-5":   "c/claude-sonnet-5-5",
		"o/gpt-6.1-sol":         "o/gpt-6.1-mini",
		"o/glm-5":               "o/glm-5", // deepseek's flash is another family
		"o/deepseek-v4.1-flash": "o/deepseek-v4.1-flash",
	} {
		m, _ := cfg.find(in)
		if got := cfg.smallFor(m).Key; got != want {
			t.Errorf("%s: got %s, want %s", in, got, want)
		}
	}
}
