package hub

import "testing"

func TestSpeedMeter(t *testing.T) {
	var m speedMeter
	m.start(1000)
	// first token 2.5s after the message went in
	m.progress(3500, 10)
	if m.ttftMs != 2500 {
		t.Fatalf("ttft = %d", m.ttftMs)
	}
	// streams 40 tok every 400ms = 100 tok/s
	for i := 1; i <= 5; i++ {
		m.progress(3500+int64(i)*400, 10+40*i)
	}
	if m.tps < 99 || m.tps > 101 {
		t.Fatalf("tps = %v", m.tps)
	}
	// a tool runs for 10s, then the next request streams 20 tok/400ms: the gap and its tokens don't count
	m.progress(15500, 400)
	m.progress(15900, 420)
	m.progress(16300, 440)
	want := float64(200+40) * 1000 / float64(2000+800)
	if m.tps != want {
		t.Fatalf("tps = %v, want %v", m.tps, want)
	}
	// the exact count right after streaming corrects the estimate: counted
	m.progress(16400, 540)
	want = float64(240+100) * 1000 / float64(2800+100)
	if m.tps != want {
		t.Fatalf("correction: tps = %v, want %v", m.tps, want)
	}
	// a new turn keeps the shown values until it measures its own
	m.start(20000)
	m.progress(20300, 5)
	if m.ttftMs != 300 || m.tps != want || m.tpsTurn {
		t.Fatalf("after new turn: ttft %d tps %v", m.ttftMs, m.tps)
	}
	// a reply that arrives in one piece after a pause (no stream before it): not counted
	m.progress(26300, 5)
	m.progress(26324, 850)
	if m.tps != want {
		t.Fatalf("batch: tps = %v, want %v", m.tps, want)
	}
}
