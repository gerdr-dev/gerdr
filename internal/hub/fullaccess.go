package hub

import (
	"github.com/coder/acp-go-sdk"

	"github.com/gerdr-dev/gerdr/internal/i18n"
)

// FullAccessMode: a mode Gerdr adds for an external ACP agent that offers none that never asks (Antigravity's
// `agy acp` has default / accept-edits / auto / plan; even "auto" asks before a file outside the workspace, and its
// --dangerously-skip-permissions is a flag of the whole process, not something a session can pick). In it Gerdr
// answers every permission request with "allow" itself and the agent never learns of the mode: it stays in whatever
// mode it was in. The id is Codex's for the same thing, so ModeLevel, the permissive-default rules and panels that
// already know "full-access" treat it alike.
const FullAccessMode = "full-access"

// gerdrFullAccess: mode is Gerdr's own full access for an agent of engine base, answered by Gerdr rather than the
// agent. Built-in engines have their own (bypassPermissions, codex's full-access) and are never given this one.
func gerdrFullAccess(base, mode string) bool {
	return mode == FullAccessMode && !builtinAgent(base)
}

// withFullAccess returns ms with FullAccessMode added when agent is external and offers no mode that acts without
// asking; ms itself otherwise. A copy, since ms may be the agent's response kept elsewhere (optCache).
func (h *Hub) withFullAccess(agent string, ms *acp.SessionModeState) *acp.SessionModeState {
	if ms == nil || len(ms.AvailableModes) == 0 || builtinAgent(h.Base(agent)) {
		return ms
	}
	for _, m := range ms.AvailableModes {
		if permissive.MatchString(string(m.Id)) {
			return ms
		}
	}
	desc := i18n.S("Gerdr 替它批准所有权限请求，不再问你", "Gerdr approves every permission request for it, without asking you")
	out := *ms
	out.AvailableModes = append(append([]acp.SessionMode(nil), ms.AvailableModes...), acp.SessionMode{
		Id: FullAccessMode, Name: i18n.S("完全访问", "Full access"), Description: &desc,
	})
	return &out
}

// allowOption: the option of a permission request that allows it once (or always, when the agent offers no once).
// "" for a plan's "ready to code?" (switch_mode), which is a question about the plan, not a permission.
func allowOption(req acp.RequestPermissionRequest) acp.PermissionOptionId {
	if req.ToolCall.Kind != nil && *req.ToolCall.Kind == acp.ToolKindSwitchMode {
		return ""
	}
	var always acp.PermissionOptionId
	for _, o := range req.Options {
		switch o.Kind {
		case acp.PermissionOptionKindAllowOnce:
			return o.OptionId
		case acp.PermissionOptionKindAllowAlways:
			always = o.OptionId
		}
	}
	return always
}

// fullAccessAnswer: the option Gerdr picks for req by itself, when the session is in Gerdr's own full access; "" to
// put the ask before the person as usual.
func (s *Session) fullAccessAnswer(req acp.RequestPermissionRequest) acp.PermissionOptionId {
	s.mu.Lock()
	mode := ""
	if s.modes != nil {
		mode = string(s.modes.CurrentModeId)
	}
	agent := s.rec.Agent
	s.mu.Unlock()
	if !gerdrFullAccess(s.h.Base(agent), mode) {
		return ""
	}
	return allowOption(req)
}

// cachedFullAccess: a mode list from optCache (what agent last reported) with Gerdr's full access added, stored back
// once so later reads get the same list. Lists cached before it existed lacked it, and a conversation not attached
// yet (its dropdown draws the cached list) or Settings' default mode offered no full access until one reattached.
// Stored, not added per read: optionsLocked runs for every session in every list, and optSets hashes a list again
// whenever it is a new slice.
func (h *Hub) cachedFullAccess(agent string, ms *acp.SessionModeState) *acp.SessionModeState {
	aug := h.withFullAccess(agent, ms)
	if aug != ms && h.opts != nil {
		h.opts.set(agent, aug, nil, nil)
	}
	return aug
}
