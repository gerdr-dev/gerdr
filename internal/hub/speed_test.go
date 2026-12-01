package hub

import "testing"

func TestSpeedMeter(t *testing.T) {
	var m speedMeter
	m.start(1000)
	// first chunk 2.5s after the message went in, then estimates every 400ms
	m.progress(3500, 10, false)
	if m.ttftMs != 2500 {
		t.Fatalf("ttft = %d", m.ttftMs)
	}
	m.progress(3900, 50, false)
	// thinking summarised in bursts: 5s without a report, then the request ends with an exact count far above the
	// estimate. The quiet time counts with its tokens: 600 tokens over 6s.
	m.progress(8900, 90, false)
	m.progress(9500, 600, true)
	if m.tps != 100 || !m.tpsTurn {
		t.Fatalf("tps = %v", m.tps)
	}
	// a tool runs 10s (no reports), then the next request streams 2s for 300 tokens: the tool's time is outside both
	m.progress(19500, 650, false)
	m.progress(21500, 900, true)
	want := float64(600+300) * 1000 / float64(6000+2000)
	if m.tps != want {
		t.Fatalf("tps = %v, want %v", m.tps, want)
	}
	// a reply in one piece (an exact count with no stream before it): left out
	m.progress(30000, 1800, true)
	if m.tps != want {
		t.Fatalf("one piece: tps = %v, want %v", m.tps, want)
	}
	// hidden thinking: the request starts generating, 8s pass without a chunk, then 2s of text and an exact count
	// of 1500 (1200 of them thinking): 1500 tokens over 10s, not over the 2s that streamed
	m.requestStart(31000)
	m.progress(39000, 1850, false)
	m.progress(41000, 3300, true)
	want = float64(600+300+1500) * 1000 / float64(6000+2000+10000)
	if m.tps != want {
		t.Fatalf("hidden thinking: tps = %v, want %v", m.tps, want)
	}
	// a new turn keeps the shown values until it measures its own
	m.start(40000)
	m.progress(40300, 5, false)
	if m.ttftMs != 300 || m.tps != want || m.tpsTurn {
		t.Fatalf("after new turn: ttft %d tps %v turn %v", m.ttftMs, m.tps, m.tpsTurn)
	}
}
