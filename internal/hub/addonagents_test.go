package hub

import (
	"testing"

	"github.com/gerdr-dev/gerdr/agents/native"
)

func TestAddonAgents(t *testing.T) {
	brought := []AgentDef{{ID: "acme", Name: "Acme", Base: "native", Prompt: "p", Icon: "i", Providers: []string{"acme"}, Addon: "acme-addon"}, {ID: "claude", Base: "native"}}
	one := func(defs ...AgentDef) AgentDef {
		t.Helper()
		for _, d := range ValidAgentDefs(WithAddonAgents(defs, brought)) {
			if d.ID == "acme" {
				return d
			}
		}
		t.Fatal("no acme")
		return AgentDef{}
	}
	if d := one(); d.Name != "Acme" || d.Hidden {
		t.Fatalf("untouched: %+v", d)
	}
	if d := one(AgentDef{ID: "acme", Hidden: true}); !d.Hidden || d.Prompt != "p" || d.Base != "native" || d.Addon == "" {
		t.Fatalf("hidden: %+v", d)
	}
	// Saved from Settings, every field said: an emptied prompt stays empty
	if d := one(AgentDef{ID: "acme", Name: "Mine", Base: "native", Providers: []string{"x"}}); d.Name != "Mine" || d.Prompt != "" || d.Providers[0] != "x" || d.Addon == "" {
		t.Fatalf("edited: %+v", d)
	}
	if d := one(AgentDef{ID: "acme", Name: "Other", Base: "claude"}); d.Base != "claude" || d.Addon != "" {
		t.Fatalf("a role of the person's own: %+v", d)
	}

	var cfg native.Config
	h, err := New(Options{Dir: t.TempDir(), ExtraAgents: WithAddonAgents(nil, brought), LLM: func() native.Config { return cfg }, AddonStatus: func(string) string { return "sign in first" }})
	if err != nil {
		t.Fatal(err)
	}
	defer h.Close()
	info := func() map[string]any {
		for _, a := range h.Agents() {
			if a["id"] == "acme" {
				return a
			}
		}
		t.Fatal("acme not listed")
		return nil
	}
	if a := info(); a["available"] != false || a["error"] != "sign in first（设置 → 扩展 → acme-addon）" || a["addon"] != "acme-addon" {
		t.Fatalf("signed out: %+v", a)
	}
	// Signed in: only its own provider's models are offered, before any conversation ran
	cfg.Providers = []native.Provider{{ID: "mine", BaseURL: "https://x", Models: []native.Model{{ID: "a"}}}, {ID: "acme", BaseURL: "https://y", Models: []native.Model{{ID: "b"}}}}
	a := info()
	ms, _ := a["models"].([]map[string]any)
	if a["available"] != true || len(ms) != 1 || ms[0]["id"] != "acme/b" || a["modes"] == nil {
		t.Fatalf("signed in: %+v", a)
	}

	// The plain Gerdr Agent too, whatever its last conversation was offered
	h.opts.set("native", nil, cfg.SessionOptions("", ""), nil)
	cfg.Providers = cfg.Providers[:1]
	for _, a := range h.Agents() {
		if a["id"] == "native" {
			if ms, _ := a["models"].([]map[string]any); len(ms) != 1 || ms[0]["id"] != "mine/a" {
				t.Fatalf("stale models: %+v", ms)
			}
		}
	}
}
