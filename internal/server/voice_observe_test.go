package server

import (
	"encoding/json"
	"reflect"
	"testing"

	"github.com/gerdr-dev/gerdr/internal/hub"
)

func TestVoiceObservesProgressAndWaiting(t *testing.T) {
	var observed voiceObservations
	var out []voiceReply
	send := func(reply voiceReply) error {
		out = append(out, reply)
		return nil
	}
	receive := func(m hub.Msg) {
		t.Helper()
		if err := observed.receive(m, send); err != nil {
			t.Fatal(err)
		}
	}
	events := func(es ...*hub.Event) { receive(hub.Msg{Events: es}) }
	update := func(raw string) *hub.Event { return &hub.Event{Kind: hub.EvUpdate, Update: json.RawMessage(raw)} }
	status := func(value string) { receive(hub.Msg{Session: &hub.Summary{Status: value}}) }

	events(
		update(`{"sessionUpdate":"agent_message_chunk","content":{"text":"Checking "}}`),
		update(`{"sessionUpdate":"agent_message_chunk","content":{"text":"the result."}}`),
		update(`{"sessionUpdate":"agent_message_chunk","content":{"text":"Hidden subagent output"},"_meta":{"gerdr":{"subagent":"sub"}}}`),
		update(`{"sessionUpdate":"tool_call"}`),
	)
	events(&hub.Event{Kind: hub.EvAsk, Request: json.RawMessage(`{"questions":[{"question":"Use blue?"}]}`)})
	status("waiting")
	status("waiting")
	events(&hub.Event{Kind: hub.EvAskDone})
	status("running")
	events(update(`{"sessionUpdate":"agent_message_chunk","content":{"text":"This is the final answer."}}`), &hub.Event{Kind: hub.EvTurnEnd})
	if want := []voiceReply{{Kind: "progress", Text: "Checking the result."}, {Kind: "waiting", Text: "Use blue?"}, {Kind: "done"}}; !reflect.DeepEqual(out, want) {
		t.Fatalf("observed %#v, want %#v", out, want)
	}
}

func TestVoiceFinalReplyExcludesTextBeforeHiddenQuestion(t *testing.T) {
	parts := replyParts([]*hub.Event{
		{Kind: hub.EvUser},
		{Kind: hub.EvUpdate, Update: json.RawMessage(`{"sessionUpdate":"agent_message_chunk","content":{"text":"Checking one more detail."}}`)},
		{Kind: hub.EvAsk},
		{Kind: hub.EvAskDone},
		{Kind: hub.EvUpdate, Update: json.RawMessage(`{"sessionUpdate":"agent_message_chunk","content":{"text":"The result is ready."}}`)},
		{Kind: hub.EvTurnEnd, StopReason: "end_turn"},
	})
	if len(parts) != 2 || parts[1] != "The result is ready." {
		t.Fatalf("reply parts: %q", parts)
	}
}
