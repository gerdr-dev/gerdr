package server

import (
	"encoding/json"
	"strings"

	"github.com/coder/acp-go-sdk"

	"github.com/gerdr-dev/gerdr/acpx"
	"github.com/gerdr-dev/gerdr/internal/hub"
)

type voiceObservations struct {
	text    strings.Builder
	hint    string
	waiting bool
}

func (v *voiceObservations) receive(message hub.Msg, send func(voiceReply) error) error {
	if message.Session != nil {
		waiting := message.Session.Status == "waiting"
		entered := waiting && !v.waiting
		v.waiting = waiting
		if entered {
			v.text.Reset()
			return send(voiceReply{Kind: "waiting", Text: v.hint})
		}
		return nil
	}

	for _, event := range message.Events {
		switch event.Kind {
		case hub.EvUser, hub.EvTurnStart:
			v.text.Reset()
		case hub.EvTurnEnd:
			v.text.Reset()
			v.hint = ""
			if err := send(voiceReply{Kind: "done"}); err != nil {
				return err
			}
		case hub.EvPermission:
			var req acp.RequestPermissionRequest
			if json.Unmarshal(event.Request, &req) == nil && req.ToolCall.Title != nil {
				v.hint = *req.ToolCall.Title
			}
		case hub.EvAsk:
			var req acpx.AskRequest
			if json.Unmarshal(event.Request, &req) == nil && len(req.Questions) > 0 {
				v.hint = req.Questions[0].Question
			}
		case hub.EvPermissionDone, hub.EvAskDone:
			v.hint = ""
		case hub.EvUpdate:
			var update struct {
				Kind    string `json:"sessionUpdate"`
				Content struct {
					Text string `json:"text"`
				} `json:"content"`
				Meta map[string]any `json:"_meta"`
			}
			if json.Unmarshal(event.Update, &update) != nil {
				continue
			}
			if meta, _ := update.Meta["gerdr"].(map[string]any); meta["subagent"] != nil || meta["parentToolCallId"] != nil {
				continue
			}
			switch update.Kind {
			case "agent_message_chunk":
				if v.text.Len() < 4<<10 {
					v.text.WriteString(update.Content.Text)
				}
			case "tool_call":
				// Text before a tool call is commentary. The last stretch of a turn
				// is sent separately as the completed reply.
				text := strings.TrimSpace(v.text.String())
				v.text.Reset()
				if text != "" {
					if err := send(voiceReply{Kind: "progress", Text: text}); err != nil {
						return err
					}
				}
			}
		}
	}
	return nil
}
