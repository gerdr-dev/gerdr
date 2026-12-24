package addons

// Models: an add-on that brings Gerdr Agent's model providers, and agents running on them.
//
// For a product whose account comes with model credit: installing its add-on and signing in is all the person should
// have to do, not copy an address and a key into Settings. Two halves, because they are known at different times:
//
//   - its service, with "models": true, reports {"type":"models","providers":[…]}: what the sign-in gives right now,
//     in the shape of config.json's llm.providers. Reported again on a new sign-in, sign-out or a changed list.
//   - addon.json's "agents" names agents of its own (AgentSpec), there from the start: signed out, the agent is listed
//     with the service's status line as the reason it can't be used yet.
//
// Nothing of this is written into config.json: it goes with the add-on, and the keys stay in this process's memory
// (ServiceStatus carries the providers without them). What the person has in config.json under the same id wins.
//
// Unlike routes, providers outlive the process that reported them until the add-on is switched off: they are addresses
// elsewhere, and a service restarting mid-turn must not take the model away from the turn.

import (
	"net/url"
	"path/filepath"
	"regexp"
	"sort"
	"strings"

	"github.com/gerdr-dev/gerdr/agents/native"
	"github.com/gerdr-dev/gerdr/internal/iconfile"
)

// AgentSpec is one agent an add-on brings (addon.json agents): Gerdr Agent with its own name, instructions and
// providers. No other engine and no command: that is a program to run, which is what the service is for.
type AgentSpec struct {
	ID   string `json:"id"`
	Name string `json:"name,omitempty"`
	// Icon: a built-in one, a sprite, or a picture file of the add-on ("icon.svg"), given to the UI as a data URL. A file
	// rather than a sprite for the agent's own mark: sprites are offered in every icon picker.
	Icon  string `json:"icon,omitempty"`
	Color string `json:"color,omitempty"`
	// Prompt: its extra instructions. {dir} is the add-on's folder, for pointing at files it ships.
	Prompt string `json:"prompt,omitempty"`
	// Providers: the provider ids it may use, its service's or the person's; the first one there is is the default.
	Providers []string `json:"providers,omitempty"`
}

// AddonAgent is an AgentSpec of a switched-on add-on.
type AddonAgent struct {
	AgentSpec
	Addon string
}

var modelID = regexp.MustCompile(`^[a-z0-9][a-z0-9-]*$`)

// Agents: the agents the switched-on add-ons bring, by add-on id. An id two of them use is the first one's.
func (m *Manager) Agents() []AddonAgent {
	st := m.readState()
	var out []AddonAgent
	seen := map[string]bool{}
	ids := m.ids()
	sort.Strings(ids)
	for _, id := range ids {
		if st.disabled(id) {
			continue
		}
		dir := filepath.Join(m.dir, id)
		mf, err := readManifest(dir)
		if err != nil || mf == nil {
			continue
		}
		for _, a := range mf.Agents {
			if !modelID.MatchString(a.ID) || len(a.Providers) == 0 || seen[a.ID] {
				continue
			}
			seen[a.ID] = true
			if v, err := iconfile.Resolve(dir, a.Icon); err == nil {
				a.Icon = v
			} else {
				a.Icon = "" // the default icon; `gerdr addon check` says why
			}
			a.Prompt = strings.ReplaceAll(a.Prompt, "{dir}", dir)
			out = append(out, AddonAgent{AgentSpec: a, Addon: id})
		}
	}
	return out
}

// cleanProviders keeps the usable providers and returns the ids of the refused ones for the log.
func cleanProviders(in []native.Provider) (ok []native.Provider, bad []string) {
	for _, p := range in {
		u, err := url.Parse(p.BaseURL)
		if !modelID.MatchString(p.ID) || err != nil || (u.Scheme != "https" && u.Scheme != "http") || u.Host == "" || len(p.Models) == 0 {
			bad = append(bad, p.ID)
			continue
		}
		p.APIKeyEnv = "" // the backend's environment isn't the add-on's to read
		ok = append(ok, p)
	}
	return ok, bad
}

// publicProviders: the providers as pages and the CLI get them, without what signs in.
func publicProviders(in []native.Provider) []native.Provider {
	out := make([]native.Provider, len(in))
	for i, p := range in {
		p.APIKey, p.Headers = "", nil
		out[i] = p
	}
	return out
}

// Provider is one an add-on brought, as pages get it (no key).
type Provider struct {
	native.Provider
	Addon string `json:"addon"`
}

// ProviderList: what the services brought, by add-on id, without keys.
func (s *Services) ProviderList() []Provider {
	out := []Provider{}
	s.eachProvider(func(addon string, p native.Provider) {
		out = append(out, Provider{Provider: publicProviders([]native.Provider{p})[0], Addon: addon})
	})
	return out
}

// WithProviders is c with the services' providers after the person's own; an id c already has stays c's.
func (s *Services) WithProviders(c native.Config) native.Config {
	taken := map[string]bool{}
	for _, p := range c.Providers {
		taken[p.ID] = true
	}
	ps := append([]native.Provider(nil), c.Providers...)
	s.eachProvider(func(_ string, p native.Provider) {
		if !taken[p.ID] {
			taken[p.ID] = true
			ps = append(ps, p)
		}
	})
	c.Providers = ps
	return c
}

func (s *Services) eachProvider(f func(addon string, p native.Provider)) {
	if s == nil {
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	ids := make([]string, 0, len(s.procs))
	for id := range s.procs {
		ids = append(ids, id)
	}
	sort.Strings(ids)
	for _, id := range ids {
		for _, p := range s.procs[id].providers {
			f(id, p)
		}
	}
}
