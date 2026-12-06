package chromeext

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sync"
	"time"

	"github.com/gerdr-dev/gerdr/internal/i18n"
)

// Performance traces (`gerdr browser trace start / stop`, the MCP's trace_start / trace_stop), modelled on Chrome
// DevTools MCP's performance_start_trace / performance_stop_trace. The `cdp` action sends one command and returns its
// reply, but a trace is a stream: Tracing.start, then Tracing.dataCollected events until Tracing.tracingComplete. So
// the recording lives here, in the process that owns the page's DevTools session, from start until stop; stop writes
// it as Chrome trace JSON (DevTools' Performance panel and Perfetto open it) and returns a short text summary
// (tracesummary.go), which is what an agent reads.
//
// The user's own Chrome (the extension's tabs) can't trace: the extension forwards only an allow-list of DevTools
// domains (browser-extension/extension/background.js DOMAINS) and Tracing isn't one of them. That protocol is shared
// with Annulo's extension, so it isn't widened for this; traces need the project's browser.

// traceCategories: what DevTools' Performance panel records (the same list as Chrome DevTools MCP), so the file opens
// there with the same tracks: main thread with JS stacks, frames, screenshots, user timing, network, the CPU profile.
var traceCategories = []string{
	"-*",
	"blink.console",
	"blink.user_timing",
	"devtools.timeline",
	"disabled-by-default-devtools.screenshot",
	"disabled-by-default-devtools.timeline",
	"disabled-by-default-devtools.timeline.invalidationTracking",
	"disabled-by-default-devtools.timeline.frame",
	"disabled-by-default-devtools.timeline.stack",
	"disabled-by-default-v8.cpu_profiler",
	"disabled-by-default-v8.cpu_profiler.hires",
	"latencyInfo",
	"loading",
	"disabled-by-default-lighthouse",
	"v8.execute",
	"v8",
}

// maxTraceBytes bounds what one recording keeps in memory. A trace with screenshots runs a few MB a second; a
// forgotten one would otherwise grow until stop. Past it the rest is dropped and stop says so.
const maxTraceBytes = 512 << 20

// recording is one running trace of one page.
type recording struct {
	tab     int
	project string
	session string
	cpu     float64
	started time.Time

	mu        sync.Mutex
	events    []json.RawMessage
	bytes     int
	truncated bool
	gone      string        // the page went away while recording
	done      chan struct{} // closed on Tracing.tracingComplete
	doneOnce  sync.Once
	unwatch   func()
}

func (r *recording) event(method string, params json.RawMessage) {
	switch method {
	case "Tracing.dataCollected":
		var p struct {
			Value []json.RawMessage `json:"value"`
		}
		if json.Unmarshal(params, &p) != nil {
			return
		}
		r.mu.Lock()
		for _, e := range p.Value {
			if r.bytes+len(e) > maxTraceBytes {
				r.truncated = true
				break
			}
			r.bytes += len(e)
			r.events = append(r.events, e)
		}
		r.mu.Unlock()
	case "Tracing.tracingComplete":
		r.doneOnce.Do(func() { close(r.done) })
	case "gerdr.gone":
		r.mu.Lock()
		if r.gone == "" {
			r.gone = i18n.S("页面关了", "The page closed")
		}
		r.events, r.bytes = nil, 0 // nobody can stop it into a file now: don't hold the memory
		r.mu.Unlock()
		r.doneOnce.Do(func() { close(r.done) })
	}
}

// Tracing: whether page tab has a trace running.
func (b *Bridge) Tracing(tab int) bool {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.traces[tab] != nil
}

// LostTrace: a trace whose page went away before it was stopped, for the caller asking to stop one (tab, or for 0
// one of session's, else of project's; project "" matches any). Says why and forgets it; "" when there is none.
func (b *Bridge) LostTrace(tab int, session, project string) string {
	b.mu.Lock()
	defer b.mu.Unlock()
	for id, r := range b.traces {
		t := b.tabs[id]
		why := ""
		switch {
		case t == nil || t.trace != r:
			why = i18n.S("页面关了", "The page closed")
		case t.Gone != "":
			why = t.Gone
		default:
			continue
		}
		r.mu.Lock()
		if r.gone != "" {
			why = r.gone
		}
		r.mu.Unlock()
		match := false
		switch {
		case tab != 0:
			match = id == tab
		case session != "":
			match = r.session == session
		default:
			match = project == "" || r.project == project
		}
		if !match {
			continue
		}
		delete(b.traces, id)
		if r.unwatch != nil {
			r.unwatch()
		}
		return fmt.Sprintf(i18n.S("页面 %d 在录制中途没了（%s），这次的 trace 丢了：重新 open，再 trace start",
			"Page %d went away during the trace (%s), so the recording is lost: open it again and trace start again"), id, why)
	}
	return ""
}

// traceStart begins a recording on t: Tracing with DevTools' categories, events reported back (and kept in the
// recording until stop), the CPU slowed down cpu times (Emulation.setCPUThrottlingRate; 4 is DevTools' "mid-tier
// mobile"), and the page reloaded after it starts when reload (to record a page load, as DevTools MCP's reload does).
func (b *Bridge) traceStart(ctx context.Context, t *Tab, a ActArgs) (*ActResult, error) {
	if t.Profile != "" {
		return nil, errors.New(i18n.S("用户自己的 Chrome（--chrome）录不了 trace：插件只放行部分 DevTools 域，没有 Tracing。在项目浏览器里打开页面（不加 --chrome）再录",
			"Traces can't be recorded in the user's own Chrome (--chrome): the extension only lets some DevTools domains through, and Tracing isn't one. Open the page in the project's browser (without --chrome) and record there"))
	}
	if a.CPU < 0 || a.CPU > 20 {
		return nil, errors.New(i18n.S("--cpu 要在 1 到 20 之间", "--cpu must be between 1 and 20"))
	}
	r := &recording{tab: t.ID, project: t.Project, session: t.Session, cpu: a.CPU, started: time.Now(), done: make(chan struct{})}
	b.mu.Lock()
	if b.traces[t.ID] != nil {
		b.mu.Unlock()
		return nil, fmt.Errorf(i18n.S("页面 %d 已经在录 trace 了：先 trace stop", "Page %d is already recording a trace: trace stop first"), t.ID)
	}
	if b.traces == nil {
		b.traces = map[int]*recording{}
	}
	b.traces[t.ID] = r
	t.trace = r
	b.mu.Unlock()
	fail := func(err error) (*ActResult, error) {
		b.mu.Lock()
		if b.traces[t.ID] == r {
			delete(b.traces, t.ID)
		}
		b.mu.Unlock()
		if r.unwatch != nil {
			r.unwatch()
		}
		if r.cpu > 1 {
			t.call(context.Background(), "Emulation.setCPUThrottlingRate", map[string]any{"rate": 1}, nil)
		}
		return nil, err
	}
	r.unwatch = t.watch.add(r.event)
	if r.cpu > 1 {
		if err := t.call(ctx, "Emulation.setCPUThrottlingRate", map[string]any{"rate": r.cpu}, nil); err != nil {
			return fail(err)
		}
	}
	err := t.call(ctx, "Tracing.start", map[string]any{
		"transferMode": "ReportEvents",
		"traceConfig": map[string]any{
			"recordMode":         "recordContinuously",
			"includedCategories": traceCategories[1:],
			"excludedCategories": []string{"*"},
		},
	}, nil)
	if err != nil {
		return fail(fmt.Errorf("Tracing.start: %w", err))
	}
	text := fmt.Sprintf(i18n.S("页面 %d 开始录 trace", "Recording a trace of page %d"), t.ID)
	if r.cpu > 1 {
		text += fmt.Sprintf(i18n.S("（CPU 降速 %gx）", " (CPU slowed down %gx)"), r.cpu)
	}
	if a.Reload {
		if _, err := t.act(ctx, "reload", ActArgs{}); err != nil {
			return &ActResult{Text: text + "\n" + i18n.S("重新加载失败：", "The reload failed: ") + err.Error()}, nil
		}
		text += i18n.S("，已重新加载页面", ", page reloaded")
	}
	return &ActResult{Text: text + i18n.S("。做要测的操作，然后 trace stop。", ". Do what you want to measure, then trace stop.")}, nil
}

// traceStop ends t's recording, writes it to file as Chrome trace JSON and returns the summary.
func (b *Bridge) traceStop(ctx context.Context, t *Tab, file string) (*ActResult, error) {
	b.mu.Lock()
	r := b.traces[t.ID]
	b.mu.Unlock()
	if r == nil {
		return nil, fmt.Errorf(i18n.S("页面 %d 没有在录 trace：先 trace start", "Page %d isn't recording a trace: trace start first"), t.ID)
	}
	forget := func() {
		b.mu.Lock()
		if b.traces[t.ID] == r {
			delete(b.traces, t.ID)
		}
		if t.trace == r {
			t.trace = nil
		}
		b.mu.Unlock()
		r.unwatch()
	}
	defer forget()
	endErr := t.call(ctx, "Tracing.end", map[string]any{}, nil)
	if r.cpu > 1 {
		t.call(ctx, "Emulation.setCPUThrottlingRate", map[string]any{"rate": 1}, nil)
	}
	if endErr != nil {
		return nil, fmt.Errorf("Tracing.end: %w", endErr)
	}
	// the buffered events arrive after Tracing.end answers, then tracingComplete; a long recording takes seconds
	wait := time.NewTimer(2 * time.Minute)
	defer wait.Stop()
	select {
	case <-r.done:
	case <-wait.C:
		return nil, errors.New(i18n.S("等了 2 分钟浏览器还没交完 trace 数据", "The browser hadn't handed over the trace data after 2 minutes"))
	case <-ctx.Done():
		return nil, ctx.Err()
	}
	r.mu.Lock()
	events, gone, truncated := r.events, r.gone, r.truncated
	r.mu.Unlock()
	if gone != "" {
		return nil, fmt.Errorf(i18n.S("页面 %d 在录制中途没了（%s），这次的 trace 丢了", "Page %d went away during the trace (%s), so the recording is lost"), t.ID, gone)
	}
	if file == "" {
		file = filepath.Join(os.TempDir(), fmt.Sprintf("gerdr-trace-%s.json", time.Now().Format("20060102-150405")))
	}
	if err := writeTrace(file, events); err != nil {
		return nil, err
	}
	s := file + "\n\n" + SummarizeTrace(events)
	if r.cpu > 1 {
		s += fmt.Sprintf("\n(CPU slowed down %gx while recording: times are what a slower device would see)", r.cpu)
	}
	if truncated {
		s += "\n" + fmt.Sprintf(i18n.S("（录得太长，超过 %d MB 的部分没留）", "(the recording ran too long: what came after %d MB was dropped)"), maxTraceBytes>>20)
	}
	return &ActResult{Text: s}, nil
}

// writeTrace writes events as {"traceEvents":[…]}, the format DevTools' Performance panel and Perfetto load.
func writeTrace(file string, events []json.RawMessage) error {
	if err := os.MkdirAll(filepath.Dir(file), 0o755); err != nil {
		return err
	}
	f, err := os.Create(file)
	if err != nil {
		return err
	}
	w := bufio.NewWriterSize(f, 1<<20)
	w.WriteString(`{"traceEvents":[`)
	for i, e := range events {
		if i > 0 {
			w.WriteString(",\n")
		}
		w.Write(e)
	}
	w.WriteString("]}\n")
	if err := w.Flush(); err != nil {
		f.Close()
		return err
	}
	return f.Close()
}
