package native

import (
	"os"
	"regexp"
	"strings"

	"github.com/gerdr-dev/gerdr/agents/native/llm"
)

// Config is the model configuration: providers and their models. In gerdr it is config.json's "llm"; the Agent
// reads it fresh before every model call (Options.Config), so a change applies on the next turn.
//
//	"llm": {
//	  "providers": [{
//	    "id": "my", "name": "My gateway", "baseUrl": "https://example.com/v1", "apiKey": "sk-…",
//	    "models": [{"id": "gpt-6.1-sol"}, {"id": "deepseek-v4-pro"}]
//	  }, {
//	    "id": "anthropic", "api": "anthropic", "baseUrl": "https://api.anthropic.com", "apiKey": "sk-ant-…",
//	    "models": [{"id": "claude-opus-5-5"}]
//	  }],
//	  "defaultModel": "my/gpt-6.1-sol"
//	}
//
// 模型只写 id 就行：协议、思考档位、上下文窗口、能不能看图按 id 猜（defaults）；猜得不对再在模型上写。
type Config struct {
	Providers    []Provider `json:"providers"`
	DefaultModel string     `json:"defaultModel,omitempty"` // provider/model
	// SmallModel: the model for small jobs (provider/model). Empty: naming a session takes a lighter model of the
	// same family from the session model's provider (smallFor), compaction the session's own model (a summary
	// written by a weaker model loses what the session needs to carry on).
	SmallModel string `json:"smallModel,omitempty"`
	// ImageModel: the model that generates images (provider/model; its Kind is image), for the native agent's
	// generate_image tool and `gerdr image gen`. Empty = pick one (resolveImage).
	ImageModel string `json:"imageModel,omitempty"`

	// listed: what the providers' model lists say, by provider id and model id (WithListed, modellist.go).
	listed map[string]map[string]ModelInfo
}

type Provider struct {
	ID   string `json:"id"`
	Name string `json:"name,omitempty"`
	// API is the provider's protocol: "" = OpenAI-compatible (each model picks chat / responses), anthropic =
	// Anthropic Messages, gemini = Google's native Gemini API (generateContent); for those two Model.API is ignored. Chosen when adding the provider: a gateway can't
	// be told apart by its URL.
	API     string `json:"api,omitempty"`
	BaseURL string `json:"baseUrl"`
	// APIKey is the key itself. (gerdr keeps a placeholder in config.json and fills the key in from secrets.json.)
	APIKey string `json:"apiKey,omitempty"` //nolint:gosec
	// APIKeyEnv: read the key from this environment variable instead (when APIKey is empty). gerdr drops these
	// variables from its agents' environment.
	APIKeyEnv string            `json:"apiKeyEnv,omitempty"`
	Headers   map[string]string `json:"headers,omitempty"`
	Models    []Model           `json:"models"`
}

type Model struct {
	ID   string `json:"id"`
	Name string `json:"name,omitempty"`
	// Kind: "chat" or "image" (an image generation model: never offered as a session's model, only used to make
	// images). Empty = guessed from the id (imageModelID).
	Kind string `json:"kind,omitempty"`
	// API：chat（Chat Completions）| responses。空 = 按 id 猜：gpt / o 系列走 responses，别的走 chat。
	// 服务商是 anthropic 协议时不看这个，一律 anthropic。
	API string `json:"api,omitempty"`
	// Thinking：思考开关的格式。Chat Completions：deepseek = thinking:{type:enabled|disabled}，空 = reasoning_effort；
	// Anthropic: adaptive = thinking:{type:adaptive} with a reasoning summary; updates = the model's short progress
	// notes instead (Opus/Sonnet 5.5, Fable 5+, the default there). Gemini: gemini = thinkingConfig with the thought
	// summaries. Guessed from the id; empty = no thinking param.
	Thinking string `json:"thinking,omitempty"`
	// Efforts：思考档位（原样发给接口的值），从低到高；DefaultEffort 是默认档。都空 = 按 id 猜。
	Efforts       []string `json:"efforts,omitempty"`
	DefaultEffort string   `json:"defaultEffort,omitempty"`
	Window        int      `json:"window,omitempty"` // 上下文窗口（token）
	// CompactAt: compact automatically once the context reaches this many tokens. Empty = 90% of the window, as
	// Claude Code does. It used to be capped at 200k to keep 1M-window requests cheap, but the composer shows
	// usage against the whole window, so the percentage never got past 20% and compaction looked broken.
	// Set it lower per model when long requests get too slow or expensive.
	// 90% leaves the summary request itself close to the limit; rather than a lower default, compact.go
	// estimates that request and sends a cut-down copy when it wouldn't leave room for the summary, and falls
	// back to dropping the oldest messages when summarizing fails.
	CompactAt int   `json:"compactAt,omitempty"`
	Images    *bool `json:"images,omitempty"` // 能不能看图
	// MaxOutput: max_tokens per request. 0 = don't send it (OpenAI protocols) / 32000 (Anthropic, where it is
	// required; Claude 4.6+ defaults to 64000).
	MaxOutput int `json:"maxOutput,omitempty"`
}

// Only：只留这几个服务商（按 id）。一个 agent 用 native 引擎、只走某家的模型（设置 → Agent 里配的 providers）；
// ids 为空 = 全部。默认模型 / 杂活模型不在留下的里面时，find 自己退回留下的第一个。
func (c Config) Only(ids []string) Config {
	if len(ids) == 0 {
		return c
	}
	keep := map[string]bool{}
	for _, id := range ids {
		keep[id] = true
	}
	out := c
	out.Providers = nil
	for _, p := range c.Providers {
		if keep[p.ID] {
			out.Providers = append(out.Providers, p)
		}
	}
	return out
}

// ModelKeys lists the configured models as "provider/model", in config order (an add-on's model picker, g.llm).
func (c Config) ModelKeys() []string {
	var out []string
	for _, m := range c.models() {
		out = append(out, m.Key)
	}
	return out
}

// KeyEnvs lists the environment variables the providers take their keys from.
func (c Config) KeyEnvs() []string {
	var out []string
	for _, p := range c.Providers {
		if p.APIKeyEnv != "" {
			out = append(out, p.APIKeyEnv)
		}
	}
	return out
}

// resolved 是一个能直接用的模型：服务商的地址 + 补全了默认值的模型属性。
type resolved struct {
	Key      string // provider/model
	Provider Provider
	Model
}

func (r resolved) endpoint() llm.Endpoint {
	key := r.Provider.APIKey
	if key == "" && r.Provider.APIKeyEnv != "" {
		key = os.Getenv(r.Provider.APIKeyEnv)
	}
	return llm.Endpoint{BaseURL: r.Provider.BaseURL, APIKey: key, Headers: r.Provider.Headers}
}

func (r resolved) client() llm.Client { return llm.New(r.API, r.endpoint()) }

func (r resolved) seesImages() bool { return r.Images != nil && *r.Images }

func (r resolved) compactAt() int {
	if r.CompactAt > 0 {
		return r.CompactAt
	}
	return r.Window * 9 / 10
}

// models lists the chat models (defaults filled in), in config order. Image models are left out: none of the
// callers (a session's model, the picker, compaction, titles) can use one.
func (c Config) models() []resolved {
	var out []resolved
	for _, m := range c.allModels() {
		if m.Kind != "image" {
			out = append(out, m)
		}
	}
	return out
}

// allModels is models with the image models too.
func (c Config) allModels() []resolved {
	var out []resolved
	for _, p := range c.Providers {
		if p.ID == "" || p.BaseURL == "" {
			continue
		}
		for _, m := range p.Models {
			if m.ID == "" {
				continue
			}
			out = append(out, resolved{Key: p.ID + "/" + m.ID, Provider: p, Model: p.withDefaults(c.fromList(p, m))})
		}
	}
	return out
}

// find 按 provider/model 找；key 为空或找不到时退回默认模型、再退回第一个。
func (c Config) find(key string) (resolved, bool) {
	ms := c.models()
	if len(ms) == 0 {
		return resolved{}, false
	}
	for _, k := range []string{key, c.DefaultModel} {
		for _, m := range ms {
			if k != "" && m.Key == k {
				return m, true
			}
		}
	}
	return ms[0], true
}

// withDefaults is the model with this provider's protocol and the defaults guessed from its id.
func (p Provider) withDefaults(m Model) Model {
	if p.API == "anthropic" || p.API == "gemini" {
		m.API = p.API
	}
	if m.Kind == "" {
		m.Kind = "chat"
		if imageModelID(m.ID) {
			m.Kind = "image"
		}
	}
	return withDefaults(m)
}

// adaptiveClaude: Claude models that think with thinking:{type:adaptive} + output_config.effort (4.6 and later;
// budget_tokens is a 400 on 4.7+).
var adaptiveClaude = regexp.MustCompile(`claude-(opus|sonnet|haiku|fable|mythos)-(4[.-][6-9]|[5-9]|\d{2})`)

// updatesClaude: the ones that take thinking.display "updates" — Opus / Sonnet 5.5 and Fable / Mythos 5+, and
// anything later. Haiku isn't on the list.
var updatesClaude = regexp.MustCompile(`claude-((opus|sonnet)-(5[.-][5-9]|[6-9]|\d{2})|(fable|mythos)-([5-9]|\d{2}))`)

// withDefaults：按模型 id 补协议、思考档位、窗口。数值来自 pi 的 models_catalog。
func withDefaults(m Model) Model {
	id := strings.ToLower(m.ID)
	if i := strings.LastIndex(id, "/"); i >= 0 {
		id = id[i+1:]
	}
	switch m.API {
	case "anthropic":
		return anthropicDefaults(m, id)
	case "gemini":
		return geminiDefaults(m, id)
	}
	gpt := strings.HasPrefix(id, "gpt-") || strings.HasPrefix(id, "o3") || strings.HasPrefix(id, "o4") || strings.HasPrefix(id, "codex")
	deepseek := strings.Contains(id, "deepseek")
	if m.API == "" {
		if gpt {
			m.API = "responses"
		} else {
			m.API = "chat"
		}
	}
	if m.Thinking == "" && deepseek {
		m.Thinking = "deepseek"
	}
	if len(m.Efforts) == 0 {
		switch {
		case gpt:
			m.Efforts = []string{"low", "medium", "high", "xhigh"}
			if m.DefaultEffort == "" {
				m.DefaultEffort = "medium"
			}
		case deepseek:
			// DeepSeek V4：思考只有 关 / 高 / 最高 三档（pi 的资料：low、medium 不认）
			m.Efforts = []string{"off", "high", "max"}
			if m.DefaultEffort == "" {
				m.DefaultEffort = "high"
			}
		}
	}
	if m.Window == 0 {
		switch {
		case gpt:
			m.Window = 272_000
		case deepseek:
			m.Window = 1_000_000
		default:
			m.Window = 128_000
		}
	}
	if m.Images == nil {
		// Every model sees images unless its config says "images": false. DeepSeek used to be guessed text-only
		// (V4 answered images with a 400), but v4.1 sees them and the guess hid images from it.
		v := true
		m.Images = &v
	}
	if m.Name == "" {
		m.Name = ModelName(m.ID)
	}
	return m
}

// anthropicDefaults: the same guesses for a model on the Anthropic protocol. Claude 4.6+ gets adaptive thinking and
// its effort levels (xhigh came with 4.7); anything else behind an Anthropic-compatible gateway gets no thinking
// parameters unless the model says so, because each gateway takes different ones.
func anthropicDefaults(m Model, id string) Model {
	if adaptiveClaude.MatchString(id) {
		if m.Thinking == "" {
			// "updates" where the model takes it, as Claude Code does: the reasoning stays hidden and what shows is
			// the model's own short notes. Those come from the "keep the user posted" line in basePrompt — without
			// it the model wrote none for many steps and nothing showed (2026-10-30).
			m.Thinking = "adaptive"
			if updatesClaude.MatchString(id) {
				m.Thinking = "updates"
			}
		}
		if len(m.Efforts) == 0 {
			if strings.Contains(id, "4-6") || strings.Contains(id, "4.6") {
				m.Efforts = []string{"low", "medium", "high", "max"}
			} else {
				m.Efforts = []string{"low", "medium", "high", "xhigh", "max"}
			}
		}
		if m.DefaultEffort == "" {
			m.DefaultEffort = "high" // sent explicitly: Opus 5.5 and Haiku 5.5 would otherwise default to medium
		}
		if m.Window == 0 {
			m.Window = 1_000_000
		}
		if m.MaxOutput == 0 {
			m.MaxOutput = 64_000
		}
	}
	if m.Window == 0 {
		switch {
		case strings.Contains(id, "deepseek"):
			m.Window = 1_000_000
		default:
			m.Window = 200_000
		}
	}
	if m.Images == nil {
		v := true // as in withDefaults: "images": false in the config for a model that can't
		m.Images = &v
	}
	if m.Name == "" {
		m.Name = ModelName(m.ID)
	}
	return m
}

// geminiDefaults: the guesses for a model on the Gemini protocol, from pi's catalog. Thinking models (2.5 and later)
// get thought summaries and levels (Gemini 3+ Pro: low / high; others minimal → high, a budget on 2.5); every
// Gemini has a 1M window. Anything else behind Google's API (claude-…) gets no thinking parameters.
func geminiDefaults(m Model, id string) Model {
	if llm.GeminiReasons(id) {
		if m.Thinking == "" {
			m.Thinking = "gemini"
		}
		if len(m.Efforts) == 0 {
			m.Efforts = llm.GeminiEfforts(id)
		}
		if m.DefaultEffort == "" {
			m.DefaultEffort = "high"
		}
	}
	if m.Window == 0 {
		if strings.HasPrefix(id, "gemini") || strings.HasPrefix(id, "gemma") {
			m.Window = 1_048_576
		} else {
			m.Window = 200_000
		}
	}
	if m.Images == nil {
		v := true
		m.Images = &v
	}
	if m.Name == "" {
		m.Name = ModelName(m.ID)
	}
	return m
}
