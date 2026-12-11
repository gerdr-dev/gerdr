package hub

// speedMeter measures how fast the agent's model answers, for the context details under the composer: output
// tokens per second, and how long the first token of a turn took (from the message going in).
//
// Measured here, from the output-token progress every adapter already sends (acpx.Progress while chunks stream,
// at most every 400ms; acpx.ProgressExact when a request ends and its exact count replaces the estimate), rather
// than per adapter: one rule for claude, codex, Gerdr Agent.
//
// The rate is taken per model request: its exact tokens over its generation time, from the moment it began
// generating (acpx.ProgressStart: claude's message_start, Gerdr Agent's request going out, codex's first reasoning /
// message item) to its end. Gerdr Agent doesn't use its stream's first event: a gateway held it until Opus's thinking
// was done, 713 tokens then "streamed" in 50ms and the turn read 628 tok/s (measured). The exact count holds thinking that never streams (Opus sends only a summary, or
// nothing), and that thinking takes time before the first visible chunk: timed from that chunk, or only over the
// gaps between reports, Opus read 450–600 tok/s (measured). Without a start mark the first streamed chunk stands in.
// What lies between requests (a tool running) is outside every request. A request with no start and no chunk
// before its exact count has no time to divide by and is left out; an agent without ProgressExact gets no rate.
type speedMeter struct {
	turnStart int64 // ms, the turn's start (0 = no turn being measured)
	firstSeen bool  // the turn's first output token arrived
	reqStart  int64 // ms the running request began generating, or its first streamed chunk (0 = between requests)
	reqBase   int   // the turn's output total when the running request began (after the previous exact count)
	tok       int   // output tokens of this turn's measured requests
	ms        int64 // their streaming time

	// What the context details show: the last measured values, kept across turns (a turn too short to measure
	// leaves the previous one up).
	tps    float64 // output tokens per second
	ttftMs int64   // first token of the last turn, ms after it started
	// tpsTurn: tps was measured in the turn under way (false = it is an earlier turn's, while this one hasn't
	// finished a request yet). The first-token time is this turn's once firstSeen.
	tpsTurn bool
}

const (
	minStreamMs  = 800 // streaming time a rate needs before it is shown
	minStreamTok = 20
)

// start: a turn began at t (ms).
func (m *speedMeter) start(t int64) {
	m.turnStart, m.firstSeen, m.reqStart, m.reqBase, m.tok, m.ms, m.tpsTurn = t, false, 0, 0, 0, 0, false
}

// requestStart: a model request began generating at t.
func (m *speedMeter) requestStart(t int64) {
	if m.turnStart != 0 {
		m.reqStart = t
	}
}

// progress: the turn's output-token total is n at t; exact = a request just ended with this count. Reports whether
// what is shown changed.
func (m *speedMeter) progress(t int64, n int, exact bool) bool {
	if m.turnStart == 0 || n <= 0 {
		return false
	}
	changed := false
	if !m.firstSeen {
		m.firstSeen = true
		m.ttftMs = t - m.turnStart
		changed = true
	}
	if !exact {
		if m.reqStart == 0 {
			m.reqStart = t
		}
		return changed
	}
	if m.reqStart > 0 && t > m.reqStart && n > m.reqBase {
		m.tok += n - m.reqBase
		m.ms += t - m.reqStart
		if m.ms >= minStreamMs && m.tok >= minStreamTok {
			m.tps = float64(m.tok) * 1000 / float64(m.ms)
			m.tpsTurn = true
			changed = true
		}
	}
	m.reqStart, m.reqBase = 0, n
	return changed
}
