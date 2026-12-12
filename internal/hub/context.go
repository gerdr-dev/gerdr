package hub

import (
	"encoding/json"
	"strings"

	"github.com/coder/acp-go-sdk"

	"github.com/gerdr-dev/gerdr/acpx"
	"github.com/gerdr-dev/gerdr/internal/agentwire"
	"github.com/gerdr-dev/gerdr/internal/ext"
)

// Gerdr's context for an external ACP agent (a config.json "command", e.g. `agy acp`).
//
// claude / codex / native get the project's memory, the repository's notes, the task folder, the system file, gerdr's
// skills and the GUI hint in their system prompt, through gerdr's own adapters (hub.go startAgent hands them
// agentwire.SessionPrompt). An external agent speaks ACP itself, and ACP has no system prompt: session/new takes cwd,
// mcpServers and _meta, and agy ignores _meta. So it got none of it — an agy session in a panel task didn't know the
// project's memory or that `gerdr` exists. It goes in front of the first message of each agent session instead, the
// way `!` output and a handoff ride along (shell.go, handoff.go): one block, English for the agent, a tag the UI
// recognises and doesn't draw (ui transcript.ts, CONTEXT). Once per agent session is enough, as for claude (read when
// its process starts): the agent keeps its history, and agy's compaction summary keeps "constraints from instruction
// files" too.

// contextPrefix starts the block. The UI, titles and "put it back in the composer" recognise it by this and skip it.
const contextPrefix = "<gerdr-context>"

func isContextBlock(raw json.RawMessage) bool {
	var b struct {
		Type string `json:"type"`
		Text string `json:"text"`
	}
	return json.Unmarshal(raw, &b) == nil && b.Type == "text" && strings.HasPrefix(b.Text, contextPrefix)
}

// externalAgent: the session runs an external ACP agent (a command line), not one of gerdr's own adapters.
func (s *Session) externalAgent() bool {
	d, ok := s.h.agentDef(s.rec.Agent)
	return ok && len(d.Command) > 0
}

// pendingContext: the context block if this agent session hasn't had it yet (Record.ContextSent), else nil. Counts
// as sent from here on: the caller puts it in the message it is about to send.
func (s *Session) pendingContext() []acp.ContentBlock {
	if !s.externalAgent() {
		return nil
	}
	s.mu.Lock()
	rec := s.rec
	loaded := s.activePlugins
	s.mu.Unlock()
	if rec.AgentSessionID == "" || rec.ContextSent == rec.AgentSessionID || loaded != rec.Tags[ext.PluginTag] {
		return nil
	}
	def, _ := s.h.agentDef(rec.Agent)
	meta := map[string]any{}
	s.h.extMeta(rec, meta) // the same _meta session/new got: project, artifacts, system file, skill folders
	// Wrapped as on the wire (_meta.gerdr.<key>): that is what the readers (acpx.GetMeta) take
	text := agentwire.ExternalPrompt(s.h.opt.Ext.Scoped(def.only()), rec.AgentSessionID, rec.Cwd, acpx.Meta(meta), def.Prompt)
	s.mu.Lock()
	s.rec.ContextSent = rec.AgentSessionID
	s.mu.Unlock()
	s.h.saveIndex()
	return []acp.ContentBlock{acp.TextBlock(contextText(text))}
}

func contextText(body string) string {
	return contextPrefix + "\n" +
		"Gerdr, the app the user talks to you through, adds this to the first message of the conversation in place of a system prompt (it has no other way to give you one). " +
		"Follow it for the whole conversation. The user didn't type it and doesn't see it, so don't answer or mention it; the user's message follows it.\n\n" +
		body + "\n</gerdr-context>"
}
