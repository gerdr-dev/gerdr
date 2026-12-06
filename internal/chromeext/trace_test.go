package chromeext

import (
	"encoding/json"
	"strings"
	"testing"
)

// A small hand-made trace: the traced page's renderer (pid 10: main thread 1, compositor 2) and another page's
// (pid 20), whose work must not count.
func TestSummarizeTrace(t *testing.T) {
	stack := func(fn, url string, line, col int, script string) []map[string]any {
		return []map[string]any{{"functionName": fn, "url": url, "lineNumber": line, "columnNumber": col, "scriptId": script}}
	}
	frame := func(name string, ts float64, args map[string]any) map[string]any {
		return map[string]any{"name": name, "ph": "I", "pid": 10, "tid": 2, "ts": ts, "args": args}
	}
	x := func(name string, pid int, ts, dur float64, args map[string]any) map[string]any {
		return map[string]any{"name": name, "ph": "X", "pid": pid, "tid": 1, "ts": ts, "dur": dur, "args": args}
	}
	needs := func(ts float64, v int) map[string]any {
		return frame("NeedsBeginFrameChanged", ts, map[string]any{"layerTreeId": 1, "data": map[string]any{"needsBeginFrame": v}})
	}
	lt := map[string]any{"layerTreeId": 1}
	evs := []map[string]any{
		{"name": "thread_name", "ph": "M", "pid": 10, "tid": 1, "args": map[string]any{"name": "CrRendererMain"}},
		{"name": "thread_name", "ph": "M", "pid": 10, "tid": 2, "args": map[string]any{"name": "Compositor"}},
		{"name": "thread_name", "ph": "M", "pid": 20, "tid": 1, "args": map[string]any{"name": "CrRendererMain"}},
		{"name": "TracingStartedInBrowser", "ph": "I", "pid": 1, "tid": 1, "ts": 1000,
			"args": map[string]any{"data": map[string]any{"frames": []map[string]any{{"processId": 10}}}}},

		// a 120 ms task: a click whose handler forced layout three times from two places
		x("RunTask", 10, 2000, 120000, nil),
		x("EventDispatch", 10, 2100, 110000, map[string]any{"data": map[string]any{"type": "click"}}),
		x("FunctionCall", 10, 2200, 100000, map[string]any{"data": map[string]any{"functionName": "onOpen", "url": "http://x/app.js", "lineNumber": 5}}),
		x("Layout", 10, 3000, 4000, map[string]any{"beginData": map[string]any{"stackTrace": stack("measure", "http://x/app.js?t=1", 8, 12, "5")}}),
		x("UpdateLayoutTree", 10, 8000, 2000, map[string]any{"beginData": map[string]any{"stackTrace": stack("measure", "http://x/app.js?t=1", 8, 12, "5")}}),
		x("Layout", 10, 12000, 1000, map[string]any{"beginData": map[string]any{"stackTrace": stack("open", "http://x/sheet.js", 3, 4, "9")}}),
		// the frame's own layout, not forced by script: no stack
		x("Layout", 10, 200000, 5000, nil),
		x("RunTask", 10, 300000, 60000, nil),
		x("RunTask", 10, 400000, 10000, nil),
		// another page's long task and forced layout
		x("RunTask", 20, 2000, 500000, nil),
		x("Layout", 20, 3000, 9000, map[string]any{"beginData": map[string]any{"stackTrace": stack("other", "http://y/o.js", 1, 1, "3")}}),

		// frames: 128 ms (BeginFrames ticking while the main thread is busy), 5 ms, 20.3 ms, then idle (a BeginFrame
		// while none is wanted doesn't start one), then 0.9 ms
		needs(1500, 1),
		frame("BeginFrame", 2000, lt), frame("BeginFrame", 18700, lt), frame("BeginFrame", 35400, lt),
		frame("DrawFrame", 130000, lt),
		frame("BeginFrame", 135000, lt), frame("DrawFrame", 140000, lt),
		frame("BeginFrame", 151700, lt), frame("DrawFrame", 172000, lt),
		frame("BeginFrame", 175000, lt),
		needs(180000, 0),
		frame("BeginFrame", 190000, lt),
		needs(500000, 1),
		frame("BeginFrame", 500100, lt), frame("DrawFrame", 501000, lt),

		// CPU profile: measure 1.1 ms, busy 2 ms (named by script id only: its URL comes from a stack); idle and
		// (program) don't count
		{"name": "ProfileChunk", "ph": "P", "pid": 10, "tid": 1, "ts": 2000, "id": "0x1", "args": map[string]any{"data": map[string]any{
			"cpuProfile": map[string]any{
				"nodes": []map[string]any{
					{"id": 1, "callFrame": map[string]any{"functionName": "(root)"}},
					{"id": 2, "parent": 1, "callFrame": map[string]any{"functionName": "(program)"}},
					{"id": 3, "parent": 1, "callFrame": map[string]any{"functionName": "(idle)"}},
					{"id": 4, "parent": 1, "callFrame": map[string]any{"functionName": "measure", "url": "http://x/app.js", "lineNumber": 6, "scriptId": 5}},
					{"id": 5, "parent": 4, "callFrame": map[string]any{"functionName": "busy", "lineNumber": 20, "scriptId": 9}},
				},
				"samples": []int{4, 4, 5, 3, 2},
			},
			"timeDeltas": []float64{100, 1000, 2000, 5000, 7000},
		}}},
	}
	raw := make([]json.RawMessage, len(evs))
	for i, e := range evs {
		raw[i], _ = json.Marshal(e)
	}
	got := SummarizeTrace(raw)
	t.Log("\n" + got)
	for _, want := range []string{
		"Recorded 501 ms.",
		"Frames: 4 drawn, 2 over 16.7 ms, 1 over 33 ms; worst 128 ms at +1.0 ms.",
		"Long tasks (>50 ms on the main thread): 2, 180 ms in all.",
		"120 ms at +1.0 ms  click event → onOpen http://x/app.js:5",
		"60.0 ms at +299 ms",
		"Forced style / layout (run synchronously by script): 3, 7.0 ms in all.",
		"6.0 ms  1 layout + 1 style recalc  measure http://x/app.js:8:12",
		"1.0 ms  1 layout  open http://x/sheet.js:3:4",
		"2.0 ms  busy http://x/sheet.js:21",
		"1.1 ms  measure http://x/app.js:7",
	} {
		if !strings.Contains(got, want) {
			t.Errorf("missing %q", want)
		}
	}
	for _, unwanted := range []string{"other", "(idle)", "(program)", "500 ms in all"} {
		if strings.Contains(got, unwanted) {
			t.Errorf("has %q, which isn't the traced page's", unwanted)
		}
	}
	// the place that forced the most comes first
	if strings.Index(got, "measure http://x/app.js:8:12") > strings.Index(got, "open http://x/sheet.js:3:4") {
		t.Error("forced layout isn't sorted by time")
	}
}

func TestSummarizeEmptyTrace(t *testing.T) {
	got := SummarizeTrace(nil)
	for _, want := range []string{"Frames: none drawn.", "Long tasks (>50 ms on the main thread): none.", "Forced style / layout (run synchronously by script): none.", "no CPU samples"} {
		if !strings.Contains(got, want) {
			t.Errorf("missing %q in %q", want, got)
		}
	}
}
