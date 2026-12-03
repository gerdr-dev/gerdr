package hub

import (
	"context"
	"os"
	"slices"
	"testing"
	"time"
)

// Real shape returned by `agy usage --json`.
const sampleAgyUsageJSON = `{"conversation_id":"","status":"SUCCESS","response":"Gemini Models\tWeekly Limit Remaining\t97%\t2026-12-10T11:24:38Z\nGemini Models\tFive Hour Limit Remaining\t91%\t2026-12-03T16:24:38Z\nClaude and GPT models\tWeekly Limit Remaining\t100%\t1970-01-01T00:00:00Z\nClaude and GPT models\tFive Hour Limit Remaining\t100%\t1970-01-01T00:00:00Z\n","command":{"name":"usage","data":{"groups":[{"name":"Gemini Models","buckets":[{"id":"gemini-weekly","name":"Weekly Limit Remaining","window":"weekly","remaining_fraction":0.9704470038414001,"reset_time":"2026-12-10T11:24:38Z"},{"id":"gemini-5h","name":"Five Hour Limit Remaining","window":"5h","remaining_fraction":0.9117879867553711,"reset_time":"2026-12-03T16:24:38Z"}]},{"name":"Claude and GPT models","buckets":[{"id":"3p-weekly","name":"Weekly Limit Remaining","window":"weekly","remaining_fraction":1,"reset_time":"1970-01-01T00:00:00Z"},{"id":"3p-5h","name":"Five Hour Limit Remaining","window":"5h","remaining_fraction":1,"reset_time":"1970-01-01T00:00:00Z"}]}]}}}`

func TestParseAgyUsage(t *testing.T) {
	u, err := parseAgyUsage([]byte(sampleAgyUsageJSON))
	if err != nil {
		t.Fatal(err)
	}
	if len(u.Limits) != 4 {
		t.Fatalf("got %d limits: %+v", len(u.Limits), u.Limits)
	}
	// Primary Gemini group comes first, 5h before weekly, no · prefix so compact tables pick it as the main row.
	if l := u.Limits[0]; l.Kind != "gemini-5h" || l.WindowMins != 300 || l.Percent != 8.8 {
		t.Fatalf("limit 0: %+v", l)
	}
	want5hReset, _ := time.Parse(time.RFC3339, "2026-12-03T16:24:38Z")
	if u.Limits[0].ResetsAt != want5hReset.UnixMilli() {
		t.Fatalf("limit 0 resetsAt = %d, want %d", u.Limits[0].ResetsAt, want5hReset.UnixMilli())
	}
	if l := u.Limits[1]; l.Kind != "gemini-weekly" || l.WindowMins != 7*24*60 || l.Percent != 3.0 {
		t.Fatalf("limit 1: %+v", l)
	}
	// Secondary 3P group carries "· Claude/GPT" and treats Unix epoch 0 reset_time as unset (0).
	if l := u.Limits[2]; l.Kind != "3p-5h" || l.Percent != 0 || l.ResetsAt != 0 || l.WindowMins != 300 {
		t.Fatalf("limit 2: %+v", l)
	}
	if l := u.Limits[3]; l.Kind != "3p-weekly" || l.Percent != 0 || l.ResetsAt != 0 || l.WindowMins != 7*24*60 {
		t.Fatalf("limit 3: %+v", l)
	}
	if u.Limits[2].Label != "5 小时 · Claude/GPT" && u.Limits[2].Label != "5 hours · Claude/GPT" {
		t.Fatalf("limit 2 label: %q", u.Limits[2].Label)
	}

	// Leading log lines before the JSON object are tolerated.
	withLogs := "W1203 warning line\n" + sampleAgyUsageJSON + "\n"
	if u2, err := parseAgyUsage([]byte(withLogs)); err != nil || len(u2.Limits) != 4 {
		t.Fatalf("with leading logs: %+v, %v", u2, err)
	}

	// Non-SUCCESS status surfaces an error.
	if _, err := parseAgyUsage([]byte(`{"status":"ERROR","error":"not logged in"}`)); err == nil {
		t.Fatal("expected error for non-SUCCESS status")
	}

	// Empty groups (e.g. API key mode) returns empty limits without error.
	uEmpty, err := parseAgyUsage([]byte(`{"status":"SUCCESS","command":{"name":"usage","data":{"groups":[]}}}`))
	if err != nil || len(uEmpty.Limits) != 0 {
		t.Fatalf("empty groups: %+v, %v", uEmpty, err)
	}
}

func TestAgyUsageTargetAndQuery(t *testing.T) {
	prevFind, prevRun := findPresetBin, runAgyUsage
	t.Cleanup(func() {
		findPresetBin = prevFind
		runAgyUsage = prevRun
	})

	installed := true
	findPresetBin = func(name string) (string, error) {
		if installed && (name == "agy" || name == "/opt/bin/agy") {
			return name, nil
		}
		return "", os.ErrNotExist
	}
	var gotBin string
	var gotEnv []string
	runAgyUsage = func(ctx context.Context, bin string, env []string) ([]byte, error) {
		gotBin = bin
		gotEnv = slices.Clone(env)
		return []byte(sampleAgyUsageJSON), nil
	}

	h, err := New(Options{Dir: t.TempDir(), noFlusher: true})
	if err != nil {
		t.Fatal(err)
	}
	defer h.Close()

	// Default preset on PATH.
	target, ok := h.agyUsageTarget()
	if !ok || target.bin != "agy" || len(target.env) != 0 {
		t.Fatalf("preset target: %+v %v", target, ok)
	}
	u := h.usageOf(context.Background(), "agy", "Antigravity", true)
	if u.Error != "" || u.Data == nil || len(u.Data.Limits) != 4 || gotBin != "agy" {
		t.Fatalf("preset usage: %+v (bin=%q)", u, gotBin)
	}

	// External ACP role running agy passes its binary and env.
	h.SetAgents([]AgentDef{{ID: "agent-3", Name: "Agy ACP", Command: []string{"/opt/bin/agy", "acp"}, Env: map[string]string{"HTTPS_PROXY": "http://127.0.0.1:7890"}}})
	target, ok = h.agyUsageTarget()
	if !ok || target.bin != "/opt/bin/agy" || !slices.Equal(target.env, []string{"HTTPS_PROXY=http://127.0.0.1:7890"}) {
		t.Fatalf("role target: %+v %v", target, ok)
	}
	u = h.usageOf(context.Background(), "agy", "Antigravity", true)
	// Within usageMinGap it returns cached data; verify queryUsage directly uses the new target.
	res, err := h.queryUsage(context.Background(), "agy")
	if err != nil || len(res.Limits) != 4 || gotBin != "/opt/bin/agy" || !slices.Equal(gotEnv, []string{"HTTPS_PROXY=http://127.0.0.1:7890"}) {
		t.Fatalf("role query: %+v %v (bin=%q env=%v)", res, err, gotBin, gotEnv)
	}

	// Hidden agy preset skips quota polling when no other agy role is configured.
	h.SetAgents([]AgentDef{{ID: "agy", Hidden: true}})
	if _, ok := h.agyUsageTarget(); ok {
		t.Fatal("hidden agy preset should not be polled")
	}

	// Missing binary returns false.
	h.SetAgents(nil)
	installed = false
	if _, ok := h.agyUsageTarget(); ok {
		t.Fatal("missing agy should not be polled")
	}
}
