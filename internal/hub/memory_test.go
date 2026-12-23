package hub

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func writeLog(t *testing.T, dir, id string, evs ...*Event) {
	t.Helper()
	var buf bytes.Buffer
	for _, e := range evs {
		b, _ := json.Marshal(e)
		buf.Write(append(b, '\n'))
	}
	if err := os.WriteFile(filepath.Join(dir, "sessions", id+".jsonl"), buf.Bytes(), 0o600); err != nil {
		t.Fatal(err)
	}
}

func newHubWith(t *testing.T, dir string, ids ...string) *Hub {
	t.Helper()
	var recs []Record
	for i, id := range ids {
		recs = append(recs, Record{ID: id, Agent: "claude", AgentSessionID: "a-" + id, CreatedAt: int64(i)})
	}
	b, _ := json.Marshal(recs)
	os.WriteFile(filepath.Join(dir, "sessions", "index.json"), b, 0o600)
	h, err := New(Options{Dir: dir, noFlusher: true}) // the tests run unloadIdle themselves
	if err != nil {
		t.Fatal(err)
	}
	return h
}

func hubDir(t *testing.T) string {
	dir := t.TempDir()
	os.MkdirAll(filepath.Join(dir, "sessions"), 0o700)
	return dir
}

// Startup only scans the logs: nothing is loaded, yet what a restart has to close is closed and the sequence numbers
// carry on from the logs.
func TestStartupScansWithoutLoading(t *testing.T) {
	dir := hubDir(t)
	writeLog(t, dir, "s1",
		&Event{Seq: 3, TS: 10, Kind: EvUser, MessageID: "m1"},
		&Event{Seq: 4, TS: 11, Kind: EvTurnStart, MessageID: "m1"},
		&Event{Seq: 5, TS: 12, Kind: EvShell, MessageID: "sh1", Text: "ls"},
		&Event{Seq: 6, TS: 13, Kind: EvPermission, ReqID: "r1"},
		&Event{Seq: 7, TS: 14, Kind: EvPermission, ReqID: "r2"},
		&Event{Seq: 8, TS: 15, Kind: EvPermissionDone, ReqID: "r2"},
	)
	writeLog(t, dir, "s2", &Event{Seq: 20, TS: 1, Kind: EvUser, MessageID: "m2"}, &Event{Seq: 21, TS: 2, Kind: EvTurnEnd})
	h := newHubWith(t, dir, "s1", "s2")
	s1, s2 := h.sessions["s1"], h.sessions["s2"]
	if isLoaded(s1) || isLoaded(s2) {
		t.Fatal("startup loaded a log")
	}
	if s1.orphanSince != 15 || s2.orphanSince != 0 {
		t.Fatalf("orphanSince = %d, %d", s1.orphanSince, s2.orphanSince)
	}
	if h.seq < 21 {
		t.Fatalf("seq %d didn't carry on from the logs", h.seq)
	}
	if got := s2.Summary().LastSeq; got != 21 {
		t.Fatalf("s2 LastSeq = %d", got)
	}
	evs := s1.Events()
	var kinds []string
	for _, e := range evs[6:] {
		kinds = append(kinds, e.Kind+":"+e.MessageID+e.ReqID)
	}
	if want := []string{"turn_end:", "shell_done:sh1", "permission_done:r1"}; strings.Join(kinds, " ") != strings.Join(want, " ") {
		t.Fatalf("recovered %q, want %q", kinds, want)
	}
	if last := evs[len(evs)-1].Seq; s1.Summary().LastSeq != last {
		t.Fatalf("LastSeq %d, last event %d", s1.Summary().LastSeq, last)
	}
}

// A log from before images moved out: loading it puts them in blobs/ and rewrites the file without them; a rewind /
// withdraw hands the bytes back.
func TestImagesLeaveTheLog(t *testing.T) {
	dir := hubDir(t)
	png := bytes.Repeat([]byte{0x89, 'P', 'N', 'G'}, 2048)
	data := base64.StdEncoding.EncodeToString(png)
	img, _ := json.Marshal(map[string]string{"type": "image", "mimeType": "image/png", "data": data})
	txt, _ := json.Marshal(map[string]string{"type": "text", "text": "看这张图"})
	writeLog(t, dir, "s1", &Event{Seq: 1, Kind: EvUser, MessageID: "m1", Content: []json.RawMessage{txt, img}})
	h := newHubWith(t, dir, "s1")
	evs := h.sessions["s1"].Events()
	if len(evs) != 1 || bytes.Contains(evs[0].Content[1], []byte(data)) || !bytes.Contains(evs[0].Content[1], []byte(BlobURL)) {
		t.Fatalf("image still inline in memory: %s", evs[0].Content[1])
	}
	file, _ := os.ReadFile(filepath.Join(dir, "sessions", "s1.jsonl"))
	if bytes.Contains(file, []byte(data)) {
		t.Fatal("log not rewritten without the image")
	}
	back := h.inflate(evs[0].Content)
	var b struct{ Type, MimeType, Data, Blob string }
	json.Unmarshal(back[1], &b)
	if b.Data != data || b.Blob != "" || b.MimeType != "image/png" || string(back[0]) != string(txt) {
		t.Fatalf("inflate: %s", back[1])
	}
}

// An idle session drops its events and reads them back on the next access; one that's running keeps them.
func TestUnloadIdle(t *testing.T) {
	dir := hubDir(t)
	writeLog(t, dir, "s1", &Event{Seq: 1, Kind: EvUser, MessageID: "m1"}, &Event{Seq: 2, Kind: EvTurnEnd})
	writeLog(t, dir, "s2", &Event{Seq: 3, Kind: EvUser, MessageID: "m2"})
	h := newHubWith(t, dir, "s1", "s2")
	s1, s2 := h.sessions["s1"], h.sessions["s2"]
	s1.Events()
	s2.Events()
	s2.mu.Lock()
	s2.running = true
	s2.mu.Unlock()
	setLastUse(s1, time.Now().Add(-2*unloadAfter))
	setLastUse(s2, time.Now().Add(-2*unloadAfter))
	h.unloadIdle()
	if isLoaded(s1) || !isLoaded(s2) {
		t.Fatalf("loaded after unloadIdle: s1 %v s2 %v", isLoaded(s1), isLoaded(s2))
	}
	if s1.Summary().LastSeq != 2 {
		t.Fatalf("LastSeq %d", s1.Summary().LastSeq)
	}
	s1.emit(&Event{Kind: EvNotice, Level: "info", Text: "hi"})
	s1.flush(true)
	evs, _ := readLog(s1.lf.Path)
	if !isLoaded(s1) || len(s1.Events()) != 3 || len(evs) != 3 {
		t.Fatalf("emit on an unloaded session: %d in memory, %d on disk", len(s1.Events()), len(evs))
	}
}

// Over budget, the least recently used idle sessions go first, even before unloadAfter.
func TestUnloadOverBudget(t *testing.T) {
	dir := hubDir(t)
	big := strings.Repeat("x", loadedBudget/2+1024)
	for _, id := range []string{"a", "b", "c"} {
		writeLog(t, dir, id, &Event{Seq: 1, Kind: EvNotice, Text: big})
	}
	h := newHubWith(t, dir, "a", "b", "c")
	for i, id := range []string{"a", "b", "c"} {
		s := h.sessions[id]
		s.Events()
		setLastUse(s, time.Now().Add(-time.Duration(3-i)*time.Minute/2)) // a oldest, all past unloadGrace
	}
	h.unloadIdle()
	a, b, c := isLoaded(h.sessions["a"]), isLoaded(h.sessions["b"]), isLoaded(h.sessions["c"])
	if a || b || !c {
		t.Fatalf("loaded: a %v b %v c %v", a, b, c)
	}
}

// The hub's flusher (hub.go, every 2 s) runs unloadIdle on its own, reading these under s.mu: a test that touched
// them bare raced it whenever it happened to cross a tick (go test -race, now and then).
func setLastUse(s *Session, t time.Time) {
	s.mu.Lock()
	s.lastUse = t
	s.mu.Unlock()
}

func isLoaded(s *Session) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.loaded
}

// Startup populates StopReason, StopError and LastText on Summary from scanLog without loading the log, and live
// record() updates them while streaming.
func TestSummaryLightweightFieldsWithoutLoading(t *testing.T) {
	dir := hubDir(t)
	writeLog(t, dir, "s1",
		&Event{Seq: 1, Kind: EvUser, MessageID: "m1"},
		&Event{Seq: 2, Kind: EvTurnStart, MessageID: "m1"},
		&Event{Seq: 3, Kind: EvUpdate, Update: json.RawMessage(`{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"hello from main"}}`)},
		&Event{Seq: 4, Kind: EvUpdate, Update: json.RawMessage(`{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"subagent noise"},"_meta":{"gerdr":{"subagent":"x"}}}`)},
		&Event{Seq: 5, Kind: EvTurnEnd, StopReason: "cancelled", Error: "interrupted"},
	)
	h := newHubWith(t, dir, "s1")
	s := h.sessions["s1"]
	if isLoaded(s) {
		t.Fatal("s1 loaded at startup")
	}
	sum := s.Summary()
	if sum.StopReason != "cancelled" || sum.StopError != "interrupted" || sum.LastText != "hello from main" {
		t.Fatalf("unexpected startup summary: stopReason=%q stopError=%q lastText=%q", sum.StopReason, sum.StopError, sum.LastText)
	}
	if isLoaded(s) {
		t.Fatal("Summary() loaded s1")
	}
	// Live turn clears stopReason/stopError and updates lastText.
	s.record(&Event{Kind: EvTurnStart, MessageID: "m2"})
	s.record(&Event{Kind: EvUpdate, Update: json.RawMessage(`{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"new reply"}}`)})
	s.record(&Event{Kind: EvTurnEnd, StopReason: "end_turn"})
	sum = s.Summary()
	if sum.StopReason != "end_turn" || sum.StopError != "" || sum.LastText != "new reply" {
		t.Fatalf("unexpected live summary: stopReason=%q stopError=%q lastText=%q", sum.StopReason, sum.StopError, sum.LastText)
	}
}

// LastReply reads the last turn's reply without loading the full log into memory, updates on live events,
// and stays cached across unloadLocked so repeated ctx.sessions.get calls don't re-read .jsonl files.
func TestLastReplyWithoutLoading(t *testing.T) {
	dir := hubDir(t)
	writeLog(t, dir, "s1",
		&Event{Seq: 1, Kind: EvUser, MessageID: "m1"},
		&Event{Seq: 2, Kind: EvUpdate, Update: json.RawMessage(`{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"old answer"}}`)},
		&Event{Seq: 3, Kind: EvTurnEnd, StopReason: "end_turn"},
		&Event{Seq: 4, Kind: EvUser, MessageID: "m2"},
		&Event{Seq: 5, Kind: EvUpdate, Update: json.RawMessage(`{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"Checking..."}}`)},
		&Event{Seq: 6, Kind: EvUpdate, Update: json.RawMessage(`{"sessionUpdate":"tool_call","toolCallId":"t1"}`)},
		&Event{Seq: 7, Kind: EvUpdate, Update: json.RawMessage(`{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"sub noise"},"_meta":{"gerdr":{"subagent":"sub1"}}}`)},
		&Event{Seq: 8, Kind: EvUpdate, Update: json.RawMessage(`{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"Done."}}`)},
		&Event{Seq: 9, Kind: EvTurnEnd, StopReason: "end_turn"},
	)
	h := newHubWith(t, dir, "s1")
	s := h.sessions["s1"]
	if isLoaded(s) {
		t.Fatal("s1 loaded at startup")
	}

	got := s.LastReply()
	if isLoaded(s) {
		t.Fatal("LastReply() loaded s1 from disk")
	}
	if got.Reply != "Checking...\n\nDone." || got.FinalReply != "Done." || got.LastPart != "Done." || got.StopReason != "end_turn" {
		t.Fatalf("unexpected startup LastReply: %+v", got)
	}

	// Live events invalidate the cache and update the reply.
	s.record(&Event{Kind: EvUser, MessageID: "m3"})
	s.record(&Event{Kind: EvUpdate, Update: json.RawMessage(`{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"Fresh reply"}}`)})
	s.record(&Event{Kind: EvTurnEnd, StopReason: "end_turn"})
	got = s.LastReply()
	if got.Reply != "Fresh reply" || got.FinalReply != "Fresh reply" || got.StopReason != "end_turn" {
		t.Fatalf("unexpected live LastReply: %+v", got)
	}

	// Unloading keeps the cached reply and subsequent LastReply calls don't reload s.events.
	s.flush(true)
	s.mu.Lock()
	s.unloadLocked()
	s.mu.Unlock()
	if isLoaded(s) {
		t.Fatal("s1 still loaded after unloadLocked")
	}
	got = s.LastReply()
	if isLoaded(s) {
		t.Fatal("LastReply() reloaded s1 after unload")
	}
	if got.Reply != "Fresh reply" || got.FinalReply != "Fresh reply" || got.StopReason != "end_turn" {
		t.Fatalf("unexpected unloaded LastReply: %+v", got)
	}
}

// Conversation streams an unloaded log from disk without populating s.events, matching the in-memory result.
func TestConversationWithoutLoading(t *testing.T) {
	dir := hubDir(t)
	writeLog(t, dir, "s1",
		&Event{Seq: 1, TS: 10, Kind: EvUser, From: "other", Content: []json.RawMessage{json.RawMessage(`{"type":"text","text":"fix it"}`)}},
		&Event{Seq: 2, TS: 20, Kind: EvUpdate, Update: json.RawMessage(`{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"Looking"}}`)},
		&Event{Seq: 3, TS: 21, Kind: EvUpdate, Update: json.RawMessage(`{"sessionUpdate":"tool_call","toolCallId":"t1"}`)},
		&Event{Seq: 4, TS: 22, Kind: EvUpdate, Update: json.RawMessage(`{"sessionUpdate":"tool_call_update","toolCallId":"t1","content":[{"type":"text","text":"huge output"}]}`)},
		&Event{Seq: 5, TS: 23, Kind: EvUpdate, Update: json.RawMessage(`{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"sub"},"_meta":{"gerdr":{"subagent":"x"}}}`)},
		&Event{Seq: 6, TS: 24, Kind: EvUpdate, Update: json.RawMessage(`{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"Fixed."}}`)},
		&Event{Seq: 7, TS: 25, Kind: EvTurnEnd, StopReason: "end_turn"},
		&Event{Seq: 8, TS: 30, Kind: EvVoiceTurn, Role: "user", Text: "hi", Turn: "v1"},
		&Event{Seq: 9, TS: 31, Kind: EvVoiceTurn, Role: "user", Text: "hi there", Turn: "v1"},
		&Event{Seq: 10, TS: 32, Kind: EvVoiceTurn, Role: "assistant", Text: "hello", Turn: "v2"},
	)
	h := newHubWith(t, dir, "s1")
	s := h.sessions["s1"]
	if isLoaded(s) {
		t.Fatal("s1 loaded at startup")
	}

	gotAll := s.Conversation(0)
	if isLoaded(s) {
		t.Fatal("Conversation(0) loaded s1 from disk")
	}
	if len(gotAll) != 4 ||
		gotAll[0]["role"] != "user" || gotAll[0]["text"] != "fix it" || gotAll[0]["from"] != "other" ||
		gotAll[1]["role"] != "agent" || gotAll[1]["text"] != "Looking\n\nFixed." ||
		gotAll[2]["role"] != "user" || gotAll[2]["text"] != "hi there" || gotAll[2]["voice"] != true ||
		gotAll[3]["role"] != "agent" || gotAll[3]["text"] != "hello" || gotAll[3]["voice"] != true {
		t.Fatalf("unexpected unloaded Conversation(0): %#v", gotAll)
	}

	gotLast := s.Conversation(2)
	if isLoaded(s) {
		t.Fatal("Conversation(2) loaded s1 from disk")
	}
	if len(gotLast) != 2 || gotLast[0]["text"] != "hi there" || gotLast[1]["text"] != "hello" {
		t.Fatalf("unexpected unloaded Conversation(2): %#v", gotLast)
	}
}

// Startup caches scanLog results in sessions/scan-cache.json keyed by (size, mtime): unchanged logs skip scanning,
// modified logs re-scan, open turns recover and cache their settled state, and a corrupt cache rebuilds cleanly.
func TestScanCacheStartup(t *testing.T) {
	dir := hubDir(t)
	writeLog(t, dir, "settled",
		&Event{Seq: 1, Kind: EvUser, MessageID: "m1"},
		&Event{Seq: 2, Kind: EvTurnStart, MessageID: "m1"},
		&Event{Seq: 3, Kind: EvUpdate, Update: json.RawMessage(`{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"all done"}}`)},
		&Event{Seq: 4, Kind: EvTurnEnd, StopReason: "end_turn"},
	)
	writeLog(t, dir, "interrupted",
		&Event{Seq: 5, Kind: EvUser, MessageID: "m2"},
		&Event{Seq: 6, Kind: EvTurnStart, MessageID: "m2"},
		&Event{Seq: 7, Kind: EvUpdate, Update: json.RawMessage(`{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"halfway"}}`)},
	)

	// First load: cold cache, recovers interrupted turn and writes scan-cache.json.
	h1 := newHubWith(t, dir, "settled", "interrupted")
	if h1.seq < 8 {
		t.Fatalf("expected h1.seq >= 8 after recovery, got %d", h1.seq)
	}
	cachePath := filepath.Join(dir, "sessions", "scan-cache.json")
	cache := loadScanCache(cachePath)
	if len(cache) != 2 {
		t.Fatalf("expected 2 cached entries, got %d", len(cache))
	}
	if cache["settled"].LastSeq != 4 || cache["settled"].LastText != "all done" || cache["settled"].StopReason != "end_turn" {
		t.Fatalf("unexpected settled cache: %+v", cache["settled"])
	}
	if cache["interrupted"].StopReason != "cancelled" || cache["interrupted"].LastText != "halfway" || cache["interrupted"].LastSeq < 8 {
		t.Fatalf("unexpected interrupted cache: %+v", cache["interrupted"])
	}
	h1.Close()

	// Make settled unreadable to prove the second startup serves it from cache without opening the file.
	settledPath := filepath.Join(dir, "sessions", "settled.jsonl")
	if err := os.Chmod(settledPath, 0o000); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.Chmod(settledPath, 0o600) })

	h2, err := New(Options{Dir: dir, noFlusher: true})
	if err != nil {
		t.Fatal(err)
	}
	sum := h2.sessions["settled"].Summary()
	if sum.LastSeq != 4 || sum.LastText != "all done" || sum.StopReason != "end_turn" {
		t.Fatalf("cached startup summary mismatch: %+v", sum)
	}
	sum2 := h2.sessions["interrupted"].Summary()
	if sum2.StopReason != "cancelled" || sum2.LastText != "halfway" {
		t.Fatalf("cached interrupted summary mismatch: %+v", sum2)
	}
	if h2.seq != h1.seq {
		t.Fatalf("h2.seq=%d, want %d", h2.seq, h1.seq)
	}
	h2.Close()

	// Restore permissions and append to settled: cache must invalidate and pick up the new state.
	if err := os.Chmod(settledPath, 0o600); err != nil {
		t.Fatal(err)
	}
	writeLog(t, dir, "settled",
		&Event{Seq: 1, Kind: EvUser, MessageID: "m1"},
		&Event{Seq: 2, Kind: EvTurnStart, MessageID: "m1"},
		&Event{Seq: 3, Kind: EvUpdate, Update: json.RawMessage(`{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"all done"}}`)},
		&Event{Seq: 4, Kind: EvTurnEnd, StopReason: "end_turn"},
		&Event{Seq: 20, Kind: EvTurnStart, MessageID: "m3"},
		&Event{Seq: 21, Kind: EvUpdate, Update: json.RawMessage(`{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"updated reply"}}`)},
		&Event{Seq: 22, Kind: EvTurnEnd, StopReason: "max_tokens"},
	)
	h3, err := New(Options{Dir: dir, noFlusher: true})
	if err != nil {
		t.Fatal(err)
	}
	sum3 := h3.sessions["settled"].Summary()
	if sum3.LastSeq != 22 || sum3.LastText != "updated reply" || sum3.StopReason != "max_tokens" {
		t.Fatalf("invalidated summary mismatch: %+v", sum3)
	}
	h3.Close()

	// Corrupt cache file: startup must ignore it and rebuild cleanly.
	if err := os.WriteFile(cachePath, []byte("{bad json"), 0o600); err != nil {
		t.Fatal(err)
	}
	h4, err := New(Options{Dir: dir, noFlusher: true})
	if err != nil {
		t.Fatal(err)
	}
	if h4.sessions["settled"].Summary().LastSeq != 22 {
		t.Fatalf("rebuild after corrupt cache failed: %+v", h4.sessions["settled"].Summary())
	}
	h4.Close()
}
