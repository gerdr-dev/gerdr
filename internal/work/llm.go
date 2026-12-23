package work

import (
	"context"
	"errors"
)

// ctx.llm: one question to a model, answered as text: no tools of its own, no conversation (that is ctx.sessions).
// Through the agents already set up here (each asks with its own account and models), so a panel needs no key.
//
//	await ctx.llm("…")                                → text
//	await ctx.llm({ prompt, system?, agent?, model?, fast?, web_search? })
//	  agent       an id from ctx.sessions.agents(); left out: the default agent, else the first that answers
//	  model       as that agent names it; left out: what its conversations use
//	  fast        a small quick model instead (Haiku and the like), for many simple questions
//	  web_search  it searches the web first; the answer is then { text, sources, searches, model, tokens, agent }

// LLMQuestion is one ctx.llm call.
type LLMQuestion struct {
	Prompt, System, Agent, Model string
	Fast, WebSearch              bool
}

// AskLLM answers one: a JSON-shaped object with text (string) and, for WebSearch, sources and searches.
type AskLLM func(ctx context.Context, panel string, q LLMQuestion) (map[string]any, error)

func (r *runner) llm(v jsValue) *promise {
	if r.r.LLM == nil {
		return r.rejected(errors.New("ctx.llm: not available here (needs Gerdr's server)"))
	}
	var q LLMQuestion
	switch x := toPlain(r.toGo(v)).(type) {
	case string:
		q.Prompt = x
	case map[string]any:
		str := func(k string) string { s, _ := x[k].(string); return s }
		q.Prompt, q.System, q.Agent, q.Model = str("prompt"), str("system"), str("agent"), str("model")
		q.Fast, _ = x["fast"].(bool)
		q.WebSearch, _ = x["web_search"].(bool)
	}
	if q.Prompt == "" {
		return r.rejected(errors.New("ctx.llm needs a prompt: ctx.llm({ prompt, system })"))
	}
	res, err := r.r.LLM(r.ctx, r.project, q)
	if err != nil {
		return r.rejected(err)
	}
	if q.WebSearch {
		return r.resolved(res)
	}
	return r.resolved(res["text"])
}
