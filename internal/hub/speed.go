package hub

// speedMeter measures how fast the agent's model answers, for the context details under the composer: output
// tokens per second while it streams, and how long the first token of a turn took (from the message going in).
//
// Measured here, from the output-token progress every adapter already sends (acpx.Progress: pushed at most every
// 400ms while chunks stream, plus the exact count when a request ends), rather than per adapter: one rule for
// claude, codex, Gerdr Agent and whatever reports progress next. Only the gaps between two reports shorter than
// streamGap count as streaming: longer ones are a tool running, the next request waiting for its first token, or
// thinking the agent doesn't stream, and counting them would read as a slow model. The tokens reported across such
// a gap are dropped with it, so the rate is that of the visible stream. A jump within burstGap counts only right
// after streaming: there it is the exact count of the request that just streamed correcting the estimate (claude's
// message_delta, measured: +561 tokens 111ms after the last estimate, the true total over the stream's time); alone
// it is a reply that came in one piece without streaming (claude after a tool call, measured: +842 in 24ms), which
// would read as thousands of tokens a second.
type speedMeter struct {
	turnStart int64 // ms, the turn's start (0 = no turn being measured)
	firstSeen bool  // the turn's first output token arrived
	lastAt    int64 // ms of the previous progress report in this turn
	lastTok   int   // its output-token total
	tok       int   // tokens counted as streamed in this turn
	ms        int64 // streaming time they took
	streaming bool  // the previous interval counted as streaming

	// What the context details show: the last measured values, kept across turns (a turn too short to measure
	// leaves the previous one up).
	tps    float64 // output tokens per second
	ttftMs int64   // first token of the last turn, ms after it started
	// tpsTurn: tps was measured in the turn under way (false = it is an earlier turn's, while this one hasn't
	// streamed enough yet). The first-token time is this turn's once firstSeen.
	tpsTurn bool
}

const (
	streamGap    = 1500 // ms between two progress reports past which it wasn't streaming
	burstGap     = 200  // ms: a jump this soon after the last report is a correction or a batch, not a stream
	minStreamMs  = 800  // streaming time a rate needs before it is shown (a few reports' worth)
	minStreamTok = 20
)

// start: a turn began at t (ms).
func (m *speedMeter) start(t int64) {
	m.turnStart, m.firstSeen, m.lastAt, m.lastTok, m.tok, m.ms, m.streaming, m.tpsTurn = t, false, 0, 0, 0, 0, false, false
}

// progress: the turn's output-token total is n at t. Reports whether what is shown changed.
func (m *speedMeter) progress(t int64, n int) bool {
	if m.turnStart == 0 || n <= 0 {
		return false
	}
	changed := false
	if !m.firstSeen {
		m.firstSeen = true
		m.ttftMs = t - m.turnStart
		changed = true
	} else if d := t - m.lastAt; d > 0 && d <= streamGap && n > m.lastTok && (d >= burstGap || m.streaming) {
		m.streaming = true
		m.tok += n - m.lastTok
		m.ms += d
		if m.ms >= minStreamMs && m.tok >= minStreamTok {
			m.tps = float64(m.tok) * 1000 / float64(m.ms)
			m.tpsTurn = true
			changed = true
		}
	} else {
		m.streaming = false
	}
	m.lastAt, m.lastTok = t, n
	return changed
}
