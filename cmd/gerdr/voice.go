package main

import (
	"bufio"
	"encoding/json"
	"errors"
	"net/url"
	"os"

	"github.com/coder/acp-go-sdk"
	"github.com/spf13/cobra"

	"github.com/gerdr-dev/gerdr/internal/addons"
	"github.com/gerdr-dev/gerdr/internal/hub"
)

func sessionMCP(dir string, manager *addons.Manager) func(hub.Record) []acp.McpServer {
	work := workMCP(dir)
	bin, _ := os.Executable()
	return func(rec hub.Record) []acp.McpServer {
		servers := work(rec)
		if bin != "" && manager.Enabled("live-voice") {
			servers = append(servers, acp.McpServer{Stdio: &acp.McpServerStdio{
				Name: "gerdr_voice", Command: bin, Args: []string{"voice", "mcp", rec.ID},
				Env: []acp.EnvVariable{{Name: "GERDR_DIR", Value: dir}},
			}})
		}
		return servers
	}
}

type voiceUpdate struct {
	Text  string `json:"text"`
	Final bool   `json:"final,omitempty"`
}

func sendVoiceUpdate(api *apiClient, session string, update voiceUpdate) error {
	if session == "" {
		return errors.New("voice replies must come from a Gerdr conversation")
	}
	return api.do("POST", "/api/sessions/"+url.PathEscape(session)+"/voice-replies", update, nil)
}

func voiceCmd() *cobra.Command {
	voice := &cobra.Command{Use: "voice", Short: "Speak in this conversation's active live call"}
	var final bool
	reply := &cobra.Command{
		Use: "reply <text>", Short: "Send a short spoken update to this conversation's active call", Args: cobra.ExactArgs(1),
		RunE: func(_ *cobra.Command, a []string) error {
			api, err := newAPIClient()
			if err != nil {
				return err
			}
			if err := sendVoiceUpdate(api, api.selfID(), voiceUpdate{Text: a[0], Final: final}); err != nil {
				return err
			}
			printJSON(map[string]bool{"ok": true})
			return nil
		},
	}
	reply.Flags().BoolVar(&final, "final", false, "Mark this as the spoken final result for the current request")
	voice.AddCommand(reply, &cobra.Command{
		Use: "mcp <session>", Hidden: true, Args: cobra.ExactArgs(1),
		RunE: func(_ *cobra.Command, a []string) error {
			api, err := newAPIClient()
			if err != nil {
				return err
			}
			return serveVoiceMCP(api, a[0])
		},
	})
	return voice
}

const voiceToolDescription = "Speak one concise message in this conversation’s active live call when it needs to be said immediately. Gerdr already forwards normal progress, approval prompts and final replies automatically. Only set final=true when this is the finished result and you want it spoken now."

func serveVoiceMCP(api *apiClient, session string) error {
	in, out := bufio.NewScanner(os.Stdin), json.NewEncoder(os.Stdout)
	for in.Scan() {
		var m rpcMsg
		if json.Unmarshal(in.Bytes(), &m) != nil || len(m.ID) == 0 {
			continue
		}
		response := map[string]any{"jsonrpc": "2.0", "id": m.ID}
		switch m.Method {
		case "initialize":
			var p struct {
				ProtocolVersion string `json:"protocolVersion"`
			}
			_ = json.Unmarshal(m.Params, &p)
			if p.ProtocolVersion == "" {
				p.ProtocolVersion = "2024-11-05"
			}
			response["result"] = map[string]any{
				"protocolVersion": p.ProtocolVersion, "capabilities": map[string]any{"tools": map[string]any{}},
				"serverInfo":   map[string]string{"name": "gerdr-voice", "version": "1"},
				"instructions": "Gerdr forwards progress and final results to an attached call automatically. voice_reply is optional for something that needs to be said aloud immediately.",
			}
		case "ping":
			response["result"] = map[string]any{}
		case "tools/list":
			response["result"] = map[string]any{"tools": []map[string]any{{
				"name": "voice_reply", "description": voiceToolDescription,
				"annotations": map[string]any{"title": "Speak in live call", "readOnlyHint": true},
				"inputSchema": map[string]any{
					"type": "object", "required": []string{"text"}, "additionalProperties": false,
					"properties": map[string]any{
						"text":  map[string]string{"type": "string", "description": "One short sentence to speak in the caller's language"},
						"final": map[string]string{"type": "boolean", "description": "This is the completed result"},
					},
				},
			}}}
		case "tools/call":
			var p struct {
				Name      string      `json:"name"`
				Arguments voiceUpdate `json:"arguments"`
			}
			err := json.Unmarshal(m.Params, &p)
			if err == nil {
				if p.Name != "voice_reply" {
					err = errors.New("unknown tool")
				} else {
					err = sendVoiceUpdate(api, session, p.Arguments)
				}
			}
			message := "Sent to the active voice call."
			if err != nil {
				message = err.Error()
			}
			response["result"] = map[string]any{
				"isError": err != nil, "content": []map[string]string{{"type": "text", "text": message}},
			}
		default:
			response["error"] = map[string]any{"code": -32601, "message": "method not found"}
		}
		if err := out.Encode(response); err != nil {
			return err
		}
	}
	return in.Err()
}
