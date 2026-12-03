package codex

import (
	"encoding/json"
	"fmt"
	"log/slog"
	"net"
	"testing"
	"time"

	"github.com/gerdr-dev/gerdr/rpcline"
)

func TestLateSteer(t *testing.T) {
	for _, tc := range []struct {
		name       string
		status     string
		gotReply   bool
		wantResume bool
		resumeFail bool
	}{
		{name: "unanswered", status: "completed", wantResume: true},
		{name: "answered in the original turn", status: "completed", gotReply: true},
		{name: "interrupted", status: "interrupted"},
		{name: "continuation fails", status: "completed", wantResume: true, resumeFail: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			a := New(slog.New(slog.DiscardHandler), nil)
			done := make(chan turnResult, 1)
			a.sessions["thread"] = &session{id: "thread", turnDone: done, items: map[string]*itemState{}}
			client, server := net.Pipe()
			t.Cleanup(func() { client.Close(); server.Close() })
			if err := server.SetDeadline(time.Now().Add(5 * time.Second)); err != nil {
				t.Fatal(err)
			}
			a.rpc = rpcline.New(client, client, a, a.log)
			notify := func(method, params string) {
				a.HandleNotification(method, json.RawMessage(params))
			}
			notify("turn/started", `{"threadId":"thread","turn":{"id":"original"}}`)
			notify("item/completed", `{"threadId":"thread","turnId":"original","item":{"type":"agentMessage","id":"answer","phase":"final_answer","text":"OK"}}`)
			notify("item/completed", `{"threadId":"thread","turnId":"original","item":{"type":"userMessage","id":"late","clientId":"user-input"}}`)
			if tc.gotReply {
				notify("item/started", `{"threadId":"thread","turnId":"original","item":{"type":"reasoning","id":"next-reasoning"}}`)
			}
			notify("turn/completed", fmt.Sprintf(`{"threadId":"thread","turn":{"id":"original","status":%q}}`, tc.status))

			wantID, wantStatus := "original", tc.status
			if tc.wantResume {
				var request struct {
					ID     json.RawMessage
					Method string
					Params struct {
						ThreadID string
						Input    []userInput
					}
				}
				if err := json.NewDecoder(server).Decode(&request); err != nil {
					t.Fatalf("waiting for continuation: %v", err)
				}
				if request.Method != "turn/start" || request.Params.ThreadID != "thread" || request.Params.Input == nil || len(request.Params.Input) != 0 {
					t.Fatalf("expected a turn/start with empty input, got %+v", request)
				}
				select {
				case r := <-done:
					t.Fatalf("prompt ended before its continuation: %+v", r)
				default:
				}
				reply := `"result":{"turn":{"id":"continued"}}`
				if tc.resumeFail {
					reply = `"error":{"code":-32603,"message":"could not start turn"}`
				}
				if _, err := fmt.Fprintf(server, "{\"id\":%s,%s}\n", request.ID, reply); err != nil {
					t.Fatal(err)
				}
				if tc.resumeFail {
					wantStatus = "failed"
				} else {
					notify("turn/started", `{"threadId":"thread","turn":{"id":"continued"}}`)
					notify("turn/completed", `{"threadId":"thread","turn":{"id":"continued","status":"completed"}}`)
					wantID = "continued"
				}
			}
			select {
			case r := <-done:
				if r.id != wantID || r.status != wantStatus {
					t.Fatalf("got %+v, want %s %s", r, wantID, wantStatus)
				}
			case <-time.After(time.Second):
				t.Fatal("prompt did not finish")
			}
		})
	}
}
