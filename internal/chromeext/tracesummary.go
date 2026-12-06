package chromeext

import (
	"encoding/json"
	"fmt"
	"sort"
	"strings"
)

// SummarizeTrace turns a recorded trace (Chrome trace events, as Tracing.dataCollected gives them) into the few lines
// an agent reads after `trace stop`: how long it ran, frames that missed their vsync, long tasks, layout / style that
// script forced synchronously (by the place that forced it), and the JS functions that took the most CPU. Like the
// action results, plain English: it is read by agents, and its numbers and names are the point.
//
// Only the traced page's renderer counts: a trace covers the whole browser (other projects' pages, the GPU process),
// and TracingStartedInBrowser / FrameCommittedInBrowser name the processes of the page's frames.
func SummarizeTrace(raw []json.RawMessage) string {
	evs := make([]traceEvent, 0, len(raw))
	for _, r := range raw {
		var e traceEvent
		if json.Unmarshal(r, &e) == nil {
			evs = append(evs, e)
		}
	}
	return summarize(evs)
}

type traceEvent struct {
	Name string          `json:"name"`
	Ph   string          `json:"ph"`
	Ts   float64         `json:"ts"`  // µs
	Dur  float64         `json:"dur"` // µs
	Pid  int             `json:"pid"`
	Tid  int             `json:"tid"`
	ID   json.RawMessage `json:"id"`
	Args json.RawMessage `json:"args"`
}

type traceFrame struct {
	FunctionName string `json:"functionName"`
	URL          string `json:"url"`
	ScriptID     any    `json:"scriptId"` // a string in stacks, a number in the CPU profile
	LineNumber   int    `json:"lineNumber"`
	ColumnNumber int    `json:"columnNumber"`
}

type ptid struct{ pid, tid int }

const (
	longTaskUs = 50_000
	vsyncUs    = 16_700
	twoVsyncUs = 33_400
	topN       = 10
)

func summarize(evs []traceEvent) string {
	sort.SliceStable(evs, func(i, j int) bool { return evs[i].Ts < evs[j].Ts })

	// the page's processes, its main threads, and where the recording starts
	pids := map[int]bool{}
	threads := map[ptid]string{}
	var start float64
	for _, e := range evs {
		switch e.Name {
		case "TracingStartedInBrowser":
			var a struct {
				Data struct {
					Frames []struct {
						ProcessID int `json:"processId"`
					} `json:"frames"`
				} `json:"data"`
			}
			json.Unmarshal(e.Args, &a)
			for _, f := range a.Data.Frames {
				if f.ProcessID != 0 {
					pids[f.ProcessID] = true
				}
			}
			if start == 0 {
				start = e.Ts
			}
		case "FrameCommittedInBrowser":
			var a struct {
				Data struct {
					ProcessID int `json:"processId"`
				} `json:"data"`
			}
			json.Unmarshal(e.Args, &a)
			if a.Data.ProcessID != 0 {
				pids[a.Data.ProcessID] = true
			}
		case "thread_name":
			var a struct {
				Name string `json:"name"`
			}
			json.Unmarshal(e.Args, &a)
			threads[ptid{e.Pid, e.Tid}] = a.Name
		}
	}
	page := func(pid int) bool { return len(pids) == 0 || pids[pid] }
	main := map[ptid]bool{}
	for k, n := range threads {
		if n == "CrRendererMain" && page(k.pid) {
			main[k] = true
		}
	}
	if start == 0 {
		for _, e := range evs {
			if e.Ph != "M" && e.Ts > 0 {
				start = e.Ts
				break
			}
		}
	}
	var end float64
	for _, e := range evs {
		if e.Ph == "M" || e.Ts < start {
			continue // metadata, and async events Chrome dates from before the recording (PipelineReporter)
		}
		if t := e.Ts + e.Dur; t > end {
			end = t
		}
	}

	var b strings.Builder
	fmt.Fprintf(&b, "Recorded %s.\n", ms(end-start))
	b.WriteString(framesLine(evs, page, start))
	b.WriteString(longTasks(evs, main, start))
	b.WriteString(forcedLayout(evs, main))
	b.WriteString(topFunctions(evs, page))
	return strings.TrimRight(b.String(), "\n")
}

// framesLine: a frame's time is from the first BeginFrame after the last draw (while the compositor wants frames) to
// its DrawFrame. A smooth frame draws within its vsync; one over 16.7 ms missed at least one, typically because the
// main thread was busy (the BeginFrames in between got nothing to draw). Time with no frames wanted (a still page,
// NeedsBeginFrameChanged 0) isn't a frame.
func framesLine(evs []traceEvent, page func(int) bool, start float64) string {
	type tree struct {
		want    bool
		started float64 // 0 = no frame under way
	}
	type key struct{ pid, tree int }
	trees := map[key]*tree{}
	var durs []float64
	worst, worstAt := 0.0, 0.0
	for _, e := range evs {
		if !page(e.Pid) {
			continue
		}
		switch e.Name {
		case "BeginFrame", "DrawFrame", "DroppedFrame", "NeedsBeginFrameChanged":
		default:
			continue
		}
		var a struct {
			LayerTreeID int `json:"layerTreeId"`
			Data        struct {
				NeedsBeginFrame *int `json:"needsBeginFrame"`
			} `json:"data"`
		}
		json.Unmarshal(e.Args, &a)
		k := key{e.Pid, a.LayerTreeID}
		t := trees[k]
		if t == nil {
			t = &tree{want: true} // a recording that starts mid-animation never sees the change to 1
			trees[k] = t
		}
		switch e.Name {
		case "NeedsBeginFrameChanged":
			if a.Data.NeedsBeginFrame != nil {
				t.want = *a.Data.NeedsBeginFrame != 0
				if !t.want {
					t.started = 0
				}
			}
		case "BeginFrame":
			if t.want && t.started == 0 {
				t.started = e.Ts
			}
		case "DrawFrame":
			if t.started >= start && t.started != 0 {
				d := e.Ts - t.started
				durs = append(durs, d)
				if d > worst {
					worst, worstAt = d, t.started
				}
			}
			t.started = 0
		}
	}
	if len(durs) == 0 {
		return "Frames: none drawn.\n"
	}
	over1, over2 := 0, 0
	for _, d := range durs {
		if d > vsyncUs {
			over1++
		}
		if d > twoVsyncUs {
			over2++
		}
	}
	return fmt.Sprintf("Frames: %d drawn, %d over 16.7 ms, %d over 33 ms; worst %s at +%s.\n",
		len(durs), over1, over2, ms(worst), ms(worstAt-start))
}

// longTasks: main-thread tasks over 50 ms (RunTask, the outermost only), each with what started it (the longest
// event, timer or animation frame in it) and the script that ran longest in it.
func longTasks(evs []traceEvent, main map[ptid]bool, start float64) string {
	type task struct {
		at, dur         float64
		cause, fn       string
		causeDur, fnDur float64
	}
	var tasks []*task
	open := map[ptid]*task{} // the long task each thread is in now
	for _, e := range evs {
		th := ptid{e.Pid, e.Tid}
		if !main[th] || e.Ph != "X" {
			continue
		}
		cur := open[th]
		if cur != nil && e.Ts >= cur.at+cur.dur {
			cur, open[th] = nil, nil
		}
		if e.Name == "RunTask" && cur == nil && e.Dur > longTaskUs && e.Ts >= start {
			t := &task{at: e.Ts, dur: e.Dur}
			tasks = append(tasks, t)
			open[th] = t
			continue
		}
		if cur == nil {
			continue
		}
		var a struct {
			Data struct {
				FunctionName string `json:"functionName"`
				URL          string `json:"url"`
				LineNumber   int    `json:"lineNumber"`
				Type         string `json:"type"` // EventDispatch
			} `json:"data"`
		}
		switch e.Name {
		case "EventDispatch", "TimerFire", "FireAnimationFrame", "FireIdleCallback", "ParseHTML":
			if e.Dur > cur.causeDur {
				json.Unmarshal(e.Args, &a)
				cur.cause, cur.causeDur = e.Name, e.Dur
				if e.Name == "EventDispatch" && a.Data.Type != "" {
					cur.cause = a.Data.Type + " event"
				}
			}
		case "FunctionCall", "EvaluateScript", "v8.compileModule", "v8.evaluateModule":
			if e.Dur > cur.fnDur {
				json.Unmarshal(e.Args, &a)
				if a.Data.FunctionName != "" || a.Data.URL != "" {
					cur.fn, cur.fnDur = place(traceFrame{FunctionName: a.Data.FunctionName, URL: a.Data.URL, LineNumber: a.Data.LineNumber}, false), e.Dur
				}
			}
		}
	}
	if len(tasks) == 0 {
		return "Long tasks (>50 ms on the main thread): none.\n"
	}
	total := 0.0
	for _, t := range tasks {
		total += t.dur
	}
	var b strings.Builder
	fmt.Fprintf(&b, "Long tasks (>50 ms on the main thread): %d, %s in all.\n", len(tasks), ms(total))
	sort.SliceStable(tasks, func(i, j int) bool { return tasks[i].dur > tasks[j].dur })
	for i, t := range tasks {
		if i == topN {
			fmt.Fprintf(&b, "  … %d more\n", len(tasks)-topN)
			break
		}
		fmt.Fprintf(&b, "  %9s at +%s", ms(t.dur), ms(t.at-start))
		switch {
		case t.cause != "" && t.fn != "":
			b.WriteString("  " + t.cause + " → " + t.fn)
		case t.cause != "" || t.fn != "":
			b.WriteString("  " + t.cause + t.fn)
		}
		b.WriteString("\n")
	}
	return b.String()
}

// forcedLayout: style recalcs and layouts that ran synchronously inside script, i.e. the ones with a JS stack (the
// devtools.timeline.stack category records it only then), grouped by the frame at the top of that stack: the line
// that read a layout property (offsetHeight, getBoundingClientRect…) or called getComputedStyle after a change.
func forcedLayout(evs []traceEvent, main map[ptid]bool) string {
	type group struct {
		where          string
		total          float64
		layout, styles int
	}
	groups := map[string]*group{}
	count, total := 0, 0.0
	for _, e := range evs {
		if (e.Name != "Layout" && e.Name != "UpdateLayoutTree") || e.Ph != "X" || !main[ptid{e.Pid, e.Tid}] {
			continue
		}
		var a struct {
			BeginData struct {
				StackTrace []traceFrame `json:"stackTrace"`
			} `json:"beginData"`
			Data struct {
				StackTrace []traceFrame `json:"stackTrace"`
			} `json:"data"`
		}
		json.Unmarshal(e.Args, &a)
		st := a.BeginData.StackTrace
		if len(st) == 0 {
			st = a.Data.StackTrace
		}
		if len(st) == 0 {
			continue
		}
		where := place(st[0], true)
		g := groups[where]
		if g == nil {
			g = &group{where: where}
			groups[where] = g
		}
		g.total += e.Dur
		if e.Name == "Layout" {
			g.layout++
		} else {
			g.styles++
		}
		count++
		total += e.Dur
	}
	if count == 0 {
		return "Forced style / layout (run synchronously by script): none.\n"
	}
	list := make([]*group, 0, len(groups))
	for _, g := range groups {
		list = append(list, g)
	}
	sort.Slice(list, func(i, j int) bool { return list[i].total > list[j].total })
	var b strings.Builder
	fmt.Fprintf(&b, "Forced style / layout (run synchronously by script): %d, %s in all. By the line that forced it:\n", count, ms(total))
	for i, g := range list {
		if i == topN {
			fmt.Fprintf(&b, "  … %d more places\n", len(list)-topN)
			break
		}
		var n []string
		if g.layout > 0 {
			n = append(n, plural(g.layout, "layout"))
		}
		if g.styles > 0 {
			n = append(n, plural(g.styles, "style recalc"))
		}
		fmt.Fprintf(&b, "  %9s  %s  %s\n", ms(g.total), strings.Join(n, " + "), g.where)
	}
	return b.String()
}

// topFunctions: JS functions by self time from the sampled CPU profile (Profile / ProfileChunk events). Each sample
// counts for the time since the one before it. Idle, "(program)" (the browser's own work) and the root are left out.
func topFunctions(evs []traceEvent, page func(int) bool) string {
	type node struct {
		frame  traceFrame
		parent int
	}
	type key struct {
		pid int
		id  string
	}
	nodes := map[key]map[int]*node{}
	self := map[string]float64{}
	scriptURL := map[string]string{} // scriptId → url, from stacks, for frames the profile names by id only
	for _, e := range evs {
		if e.Name == "Layout" || e.Name == "UpdateLayoutTree" {
			var a struct {
				BeginData struct {
					StackTrace []traceFrame `json:"stackTrace"`
				} `json:"beginData"`
			}
			json.Unmarshal(e.Args, &a)
			for _, f := range a.BeginData.StackTrace {
				if f.URL != "" {
					scriptURL[fmt.Sprint(f.ScriptID)] = f.URL
				}
			}
		}
	}
	for _, e := range evs {
		if e.Name != "ProfileChunk" || !page(e.Pid) {
			continue
		}
		var a struct {
			Data struct {
				CPUProfile struct {
					Nodes []struct {
						ID        int        `json:"id"`
						Parent    int        `json:"parent"`
						CallFrame traceFrame `json:"callFrame"`
					} `json:"nodes"`
					Samples []int `json:"samples"`
				} `json:"cpuProfile"`
				TimeDeltas []float64 `json:"timeDeltas"`
			} `json:"data"`
		}
		if json.Unmarshal(e.Args, &a) != nil {
			continue
		}
		k := key{e.Pid, string(e.ID)}
		ns := nodes[k]
		if ns == nil {
			ns = map[int]*node{}
			nodes[k] = ns
		}
		for _, n := range a.Data.CPUProfile.Nodes {
			ns[n.ID] = &node{frame: n.CallFrame, parent: n.Parent}
		}
		for i, id := range a.Data.CPUProfile.Samples {
			if i >= len(a.Data.TimeDeltas) || a.Data.TimeDeltas[i] <= 0 {
				continue
			}
			n := ns[id]
			if n == nil {
				continue
			}
			switch n.frame.FunctionName {
			case "(idle)", "(program)", "(root)":
				continue
			}
			f := n.frame
			if f.URL == "" {
				f.URL = scriptURL[fmt.Sprint(f.ScriptID)]
			}
			// the profile's lines are 0-based; stacks in trace events (and editors) count from 1
			f.LineNumber++
			f.ColumnNumber++
			self[place(f, false)] += a.Data.TimeDeltas[i]
		}
	}
	if len(self) == 0 {
		return "JS by self time: no CPU samples.\n"
	}
	type fn struct {
		where string
		us    float64
	}
	list := make([]fn, 0, len(self))
	for w, us := range self {
		list = append(list, fn{w, us})
	}
	sort.Slice(list, func(i, j int) bool { return list[i].us > list[j].us })
	var b strings.Builder
	b.WriteString("JS by self time (CPU profile):\n")
	for i, f := range list {
		if i == topN {
			break
		}
		fmt.Fprintf(&b, "  %9s  %s\n", ms(f.us), f.where)
	}
	return b.String()
}

// place: "function url:line[:col]", the query string dropped (dev servers add version stamps).
func place(f traceFrame, col bool) string {
	name := f.FunctionName
	if name == "" {
		name = "(anonymous)"
	}
	u := f.URL
	if i := strings.IndexByte(u, '?'); i >= 0 {
		u = u[:i]
	}
	if u == "" {
		return name
	}
	if f.LineNumber <= 0 {
		return name + " " + u
	}
	if col && f.ColumnNumber > 0 {
		return fmt.Sprintf("%s %s:%d:%d", name, u, f.LineNumber, f.ColumnNumber)
	}
	return fmt.Sprintf("%s %s:%d", name, u, f.LineNumber)
}

func ms(us float64) string {
	switch {
	case us >= 10_000_000:
		return fmt.Sprintf("%.0f s", us/1e6)
	case us >= 1_000_000:
		return fmt.Sprintf("%.2f s", us/1e6)
	case us >= 100_000:
		return fmt.Sprintf("%.0f ms", us/1e3)
	default:
		return fmt.Sprintf("%.1f ms", us/1e3)
	}
}

func plural(n int, what string) string {
	if n == 1 {
		return "1 " + what
	}
	return fmt.Sprintf("%d %ss", n, what)
}
