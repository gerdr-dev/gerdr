package addons

// Add-on services: an add-on's addon.json can name a long-running process ({"service": {"command": …}}). gerdr's
// backend starts it, restarts it when it dies, and stops it when the add-on is removed, switched off or its
// addon.json changes.
//
// Why the backend and not the UI: an add-on's UI half runs in every window that is open — the App, a remote browser,
// the phone — and none of them while no window is. Something that owns a device (a Bluetooth wristband accepts one
// connection at a time) or has to keep running needs exactly one copy, alive as long as gerdr is: the backend.
//
// Protocol: newline-delimited JSON over stdin / stdout, one object per line with a "type".
//
//	gerdr → service (stdin)
//	  {"type":"hello","version":"…","addon":"<id>","lang":"zh"}   first line of every start; lang: the computer's
//	                                                    language (zh / en), what Gerdr's texts it passes on are in
//	  {"type":"sessions","sessions":[…]}                the open sessions; right after hello, then whenever one of
//	                                                    the fields changes (not on every token: see server/addonsvc.go)
//	  {"type":"message","data":…}                       sent by the add-on's UI half (g.service.send)
//	  {"type":"pending","pending":[…]}                  only with "pending": true — what agents wait on a person for
//	                                                    (approvals, questions); after the greeting, then on change
//	  {"type":"answered","reqId":"…","error":"…"}       how an "answer" went (no error = it was taken)
//	  {"type":"get","id":"…","source":"gitlab","key":"…"}  only for an add-on with "states": what is this thing like
//	                                                    now? Gerdr asks for each key someone waits on, at once and
//	                                                    then every poll interval (addon.json states[].poll)
//	service → gerdr (stdout)
//	  {"type":"status","text":"…"}                      one line shown under the add-on in Settings → Add-ons
//	  {"type":"status","text":"…","links":{"panel":"http://127.0.0.1:7858"}}
//	                                                    also the addresses of the add-on's "link" settings, by key
//	                                                    (http/https only): pages the service serves on a port only it
//	                                                    knows. A status line without "links" keeps the last ones;
//	                                                    a restart clears them.
//	  {"type":"message","data":…}                       to the add-on's UI half in every open window (g.service.on)
//	  {"type":"answer","session":"…","reqId":"…","optionId":"…"}          approve / reject, as the person would
//	  {"type":"answer","session":"…","reqId":"…","answers":{"<q id>":["…"]}}   answer a question ("skip":true = don't)
//	                                                    only with "pending": true (server/addonsvc.go checks the rest)
//	  {"type":"state","id":"…","key":"…","state":{…},"detail":"…","url":"…"}
//	                                                    the answer to a get (or, without an id, a state it noticed by
//	                                                    itself: source one of its "states", default the add-on's id)
//	  {"type":"error","id":"…","reason":"…","retry":false}
//	                                                    a get it can't answer: retry false = a person has to act
//	                                                    (not logged in, no such thing), true = try again soon
//	  {"type":"scopes","scopes":[{"kind":"mail","key":"me@example.com/*","title":"me@example.com"}]}
//	                                                    the parts of what it emits a subscriber may want alone (one
//	                                                    mailbox of several): key patterns offered next to its events
//	                                                    in ctx.events.catalog. Each line replaces the last; a restart
//	                                                    clears them. kind empty = all its kinds (Scoped)
//	  {"type":"routes","routes":[{"from":"https://api.example.com","to":"http://127.0.0.1:7861"}]}
//	                                                    only with "routes": true — agents whose API address starts
//	                                                    with from talk to to instead while this run lasts (routes.go)
//	  {"type":"models","providers":[{"id":"acme","name":"Acme","baseUrl":"https://…/v1","apiKey":"…","models":[…]}]}
//	                                                    only with "models": true — model providers for Gerdr Agent, as
//	                                                    in config.json llm.providers (models.go). Each line replaces the
//	                                                    last; kept over a restart, gone when the add-on is switched off
//
// stdin closing means gerdr is going away: the service should clean up (close its device) and exit. gerdr waits a few
// seconds for that before it kills the process group. stderr goes to <dir>/logs/addons/<id>.log.
//
// "onDemand": true: started by the first message from the UI half rather than with Gerdr, and left alone once it exits
// (by itself, when it has nothing more to do, or by crashing) until the next message. Gerdr never stops it for being
// quiet: only the service knows whether it is idle or busy with something long (a download, a connection). Why not a
// condition on the settings in addon.json instead: when a process is needed is the add-on's to say, in its own code.
//
// GERDR_ADDON_DATA (<dir>/addon-data/<id>) is where a service keeps its files. Not the add-on's folder: every change
// there counts as the add-on being edited (Manager.Watch), so a service writing into it would reload the add-ons in
// every open window once a second — and an update from a store replaces that folder.

import (
	"bufio"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"runtime"
	"strings"
	"sync"
	"time"

	"github.com/gerdr-dev/gerdr/agents/native"
	"github.com/gerdr-dev/gerdr/internal/events"
	"github.com/gerdr-dev/gerdr/sysenv"
)

type ServiceSpec struct {
	// Command: a name looked up on PATH (the login shell's, like agents get), an absolute path, or a path relative to
	// the add-on's folder ("./bin/x"). ~ is expanded, and {os} / {arch} become Go's names for this computer
	// ("./bin/proxy-{os}-{arch}" → proxy-darwin-arm64), so an add-on can ship a compiled program per platform; on
	// Windows a path without ".exe" is also tried with it.
	Command string            `json:"command"`
	Args    []string          `json:"args,omitempty"`
	Env     map[string]string `json:"env,omitempty"`
	// Events: event patterns (docs/dev/EVENTS.md: "source/kind" with * globs) the service gets on its stdin as
	// {"type":"event","event":{…}}.
	Events []string `json:"events,omitempty"`
	// Pending: the service sees what agents wait on a person for and may answer it (approve a command, answer a
	// question) — the person's own power, handed over when they install an add-on that asks for it. Off unless the
	// add-on says so: an add-on that only drives a device has no business approving commands.
	Pending bool `json:"pending,omitempty"`
	// Routes: the service may take over agents' model API traffic ({"type":"routes"}, routes.go) — it then sees
	// their API keys. Off unless the add-on says so, for the same reason as Pending.
	Routes bool `json:"routes,omitempty"`
	// Models: the service brings model providers for Gerdr Agent ({"type":"models"}, models.go): conversations put on
	// one go to the address it names. Off unless the add-on says so.
	Models bool `json:"models,omitempty"`
	// Receipts: the service answers every event it gets with {"type":"handled","event":"<id>","error"?,"data"?} —
	// whether it delivered it (posted the message, sent the mail) — so whoever sent the event can wait to know
	// (events/receipts.go). Without it, nobody waits: an event is delivered and forgotten, as before.
	Receipts bool `json:"receipts,omitempty"`
	// OnDemand: not kept running; started by a message from the UI half (g.service.send), and not restarted when it
	// exits. For work only some of the add-on's users need, so the others don't carry a process for it.
	OnDemand bool `json:"onDemand,omitempty"`
}

// ServiceStatus is what Settings → Add-ons and g.service.status() show.
type ServiceStatus struct {
	State  string            `json:"state"`            // starting / running / exited (waiting to restart) / idle (onDemand, waiting for a message) / stopped
	PID    int               `json:"pid,omitempty"`    // while running
	Text   string            `json:"text,omitempty"`   // the service's own one-liner ({"type":"status"})
	Links  map[string]string `json:"links,omitempty"`  // "link" settings' addresses, by key ({"type":"status","links"})
	Routes []Route           `json:"routes,omitempty"` // API addresses it serves for agents now ({"type":"routes"})
	// Providers: the model providers it brings ({"type":"models"}), without their keys
	Providers []native.Provider `json:"providers,omitempty"`
	Scopes    []Scope           `json:"scopes,omitempty"` // key patterns of its events to pick from ({"type":"scopes"})
	Error     string            `json:"error,omitempty"`  // why it is not running: command not found, last exit + stderr tail
	Restarts  int               `json:"restarts,omitempty"`
	Since     int64             `json:"since"` // unix ms of the last state change
}

// Services runs the add-ons' services. The zero value is not usable: NewServices.
type Services struct {
	m       *Manager
	log     *slog.Logger
	logDir  string
	dataDir string
	// Env is the environment a service starts with (sysenv.ChildEnv: login PATH, gerdr on PATH, GERDR_DIR, no secrets).
	Env func() []string
	// Greeting: the lines a freshly started service gets first (hello, the current sessions).
	Greeting func(id string) [][]byte
	// OnStatus / OnMessage: pushed to the UI (hub broadcasts).
	OnStatus func(id string, st ServiceStatus)
	// OnModels: the providers services bring changed (Providers).
	OnModels  func()
	OnMessage func(id string, data json.RawMessage)
	// OnEvent: the service emitted an event ({"type":"event","event":{…}}); its source defaults to the add-on's id.
	OnEvent func(id string, event json.RawMessage)
	// PendingLine: the current {"type":"pending",…} line, given to a "pending" service after its greeting.
	PendingLine func() []byte
	// OnAnswer: a "pending" service answered one ({"type":"answer",…}, the whole line); the error goes back to it.
	OnAnswer func(id string, line json.RawMessage) error
	// OnState: a service reported a state by itself ({"type":"state"} without an id, the whole line).
	OnState func(id string, line json.RawMessage)
	// OnHandled: a "receipts" service answered an event it got ({"type":"handled"}): errText "" = delivered.
	OnHandled func(id, event, errText string, data json.RawMessage)

	syncMu sync.Mutex // one Sync at a time: an old process must be gone before its replacement starts
	mu     sync.Mutex
	procs  map[string]*svcProc
	closed bool
}

type svcProc struct {
	id, dir   string
	spec      ServiceSpec
	states    []string // the sources it reports the state of (addon.json states)
	installed int64    // serviceEntry.installed when it started
	stop      chan struct{}
	done      chan struct{}

	// guarded by Services.mu
	st ServiceStatus
	in chan []byte // stdin of the current run; nil while not running
	// providers: what it brings, keys included (st.Providers is without); over runs of the process, unlike routes
	providers []native.Provider
	settings  string // the settings line last sent to the current run (sendSettings)
	// asks: gets waiting for their answer, by request id (Get); answered with nil when the run ends
	asks map[string]chan json.RawMessage
	// queue: an onDemand service's messages not yet written to it, oldest first. They don't go through in: one sent
	// while the process is on its way out stays here and starts the next. woke (one slot) says there may be some.
	queue [][]byte
	woke  chan struct{}
	took  bool // the current run was given one from the queue
}

// maxQueue: how many lines may wait for a service (its stdin channel, an onDemand one's queue).
const maxQueue = 256

// next takes the oldest queued message; nil: none.
func (s *Services) next(p *svcProc) []byte {
	s.mu.Lock()
	defer s.mu.Unlock()
	if len(p.queue) == 0 {
		return nil
	}
	b := p.queue[0]
	p.queue = p.queue[1:]
	return b
}

// NewServices: logs and per-add-on data go under the manager's root (gerdr's data directory).
func NewServices(m *Manager, log *slog.Logger) *Services {
	return &Services{m: m, log: log, logDir: filepath.Join(m.root, "logs", "addons"), dataDir: filepath.Join(m.root, "addon-data"),
		procs: map[string]*svcProc{}}
}

// Sync starts, stops and restarts services to match the add-on directory. Call it at startup and whenever the
// directory changes (Manager.Watch).
func (s *Services) Sync() {
	s.syncMu.Lock()
	defer s.syncMu.Unlock()
	want := s.m.services()
	s.mu.Lock()
	if s.closed {
		s.mu.Unlock()
		return
	}
	var stopping []*svcProc
	replaced := map[string]*svcProc{}
	for id, p := range s.procs {
		w, ok := want[id]
		if !ok || !reflect.DeepEqual(w.spec, p.spec) || w.dir != p.dir || !reflect.DeepEqual(w.states, p.states) || w.installed != p.installed {
			stopping = append(stopping, p)
			replaced[id] = p
			delete(s.procs, id)
		}
	}
	var starting []*svcProc
	for id, w := range want {
		if _, ok := s.procs[id]; ok {
			continue
		}
		p := &svcProc{id: id, dir: w.dir, spec: w.spec, states: w.states, installed: w.installed, stop: make(chan struct{}), done: make(chan struct{}), woke: make(chan struct{}, 1),
			st: ServiceStatus{State: "starting", Since: time.Now().UnixMilli()}}
		if w.spec.OnDemand {
			p.st.State = "idle"
		}
		if old := replaced[id]; old != nil && w.spec.Models {
			p.providers, p.st.Providers = old.providers, old.st.Providers // an update isn't a sign-out
		}
		s.procs[id] = p
		starting = append(starting, p)
	}
	s.mu.Unlock()
	for _, p := range stopping {
		close(p.stop)
	}
	// A changed addon.json or a new install: the old process has to be gone before the new one opens the same device.
	for _, p := range stopping {
		<-p.done
		if _, ok := want[p.id]; !ok {
			s.emit(p.id, ServiceStatus{State: "stopped", Since: time.Now().UnixMilli()})
			if len(p.providers) > 0 && s.OnModels != nil {
				s.OnModels()
			}
		}
	}
	for _, p := range starting {
		go s.run(p)
	}
	// Settings → Add-ons changed (the state file is watched too): running services get their new values
	s.mu.Lock()
	running := make([]*svcProc, 0, len(s.procs))
	for _, p := range s.procs {
		running = append(running, p)
	}
	s.mu.Unlock()
	for _, p := range running {
		s.sendSettings(p, false)
	}
}

// settingsLine: {"type":"settings","settings":{…}}, what a service reads its add-on's settings from (tokens too: a
// service can't call g.settings.get, it isn't a page).
func (s *Services) settingsLine(id string) []byte {
	b, _ := json.Marshal(map[string]any{"type": "settings", "settings": s.m.SettingsOf(id)})
	return b
}

// sendSettings gives a running service its settings when they changed since the last time (always, with force).
func (s *Services) sendSettings(p *svcProc, force bool) {
	line := s.settingsLine(p.id)
	s.mu.Lock()
	in := p.in
	same := p.settings == string(line)
	if in != nil && (force || !same) {
		p.settings = string(line)
	}
	s.mu.Unlock()
	if in == nil || (same && !force) {
		return
	}
	select {
	case in <- line:
	default:
		s.log.Warn("addon service not reading stdin, dropped its settings", "addon", p.id)
	}
}

// Close stops every service and waits for them (each gets its stdin closed and a few seconds to exit).
func (s *Services) Close() {
	s.mu.Lock()
	s.closed = true
	procs := s.procs
	s.procs = map[string]*svcProc{}
	s.mu.Unlock()
	for _, p := range procs {
		close(p.stop)
	}
	for _, p := range procs {
		<-p.done
	}
}

// Status of one add-on's service; nil when it has none.
func (s *Services) Status(id string) *ServiceStatus {
	s.mu.Lock()
	defer s.mu.Unlock()
	if p := s.procs[id]; p != nil {
		st := p.st
		return &st
	}
	return nil
}

// Send writes one line (a JSON object, no newline) to a service's stdin, starting an onDemand one that isn't running.
func (s *Services) Send(id string, line []byte) error {
	s.mu.Lock()
	p := s.procs[id]
	var in chan []byte
	if p != nil {
		in = p.in
	}
	s.mu.Unlock()
	if p == nil {
		return fmt.Errorf("add-on %q has no service", id)
	}
	if p.spec.OnDemand {
		if in == nil {
			// Said to the sender now: it would otherwise wait for an answer from a process that can't start
			if _, _, err := s.resolve(p); err != nil {
				return fmt.Errorf("add-on %q: %w", id, err)
			}
		}
		s.mu.Lock()
		full := len(p.queue) >= maxQueue
		if !full {
			p.queue = append(p.queue, line)
		}
		s.mu.Unlock()
		if full {
			return fmt.Errorf("add-on %q: service is not reading its stdin", id)
		}
		select {
		case p.woke <- struct{}{}:
		default:
		}
		return nil
	}
	if in == nil {
		return fmt.Errorf("add-on %q: service is not running", id)
	}
	select {
	case in <- line:
		return nil
	default:
		return fmt.Errorf("add-on %q: service is not reading its stdin", id)
	}
}

// SendWhere sends a line to every running service whose addon.json service.events pick says yes to (an event, to
// the services subscribed to it). A service that is not keeping up loses it (logged). before, when not nil, gets the
// "receipts" services among them first — the ones that will answer — so their answers can't arrive before anyone
// expects them; one whose stdin is full is left out, as it never gets the line.
func (s *Services) SendWhere(pick func(patterns []string) bool, line []byte, before func(receipts []string)) {
	s.mu.Lock()
	var ins []chan []byte
	var ids []string
	var answer []bool
	for id, p := range s.procs {
		if p.in != nil && len(p.spec.Events) > 0 && pick(p.spec.Events) {
			ins = append(ins, p.in)
			ids = append(ids, id)
			answer = append(answer, p.spec.Receipts)
		}
	}
	s.mu.Unlock()
	if before != nil {
		var r []string
		for i, in := range ins {
			if answer[i] && len(in) < cap(in) {
				r = append(r, ids[i])
			}
		}
		if len(r) > 0 {
			before(r)
		}
	}
	for i, in := range ins {
		select {
		case in <- line:
		default:
			s.log.Warn("addon service not reading stdin, dropped an event", "addon", ids[i])
		}
	}
}

// contains: is x in l?
func contains(l []string, x string) bool {
	for _, y := range l {
		if y == x {
			return true
		}
	}
	return false
}

// Get asks an add-on's service what one thing is like now ({"type":"get"}) and waits for its "state" or "error"
// line (the whole line is returned). An error: the service isn't running, not reading, gone before it answered,
// or slower than timeout.
func (s *Services) Get(id, source, key string, timeout time.Duration) (json.RawMessage, error) {
	reqID := fmt.Sprintf("g%d", time.Now().UnixNano())
	line, _ := json.Marshal(map[string]any{"type": "get", "id": reqID, "source": source, "key": key})
	ch := make(chan json.RawMessage, 1)
	s.mu.Lock()
	p := s.procs[id]
	if p == nil || p.in == nil {
		s.mu.Unlock()
		return nil, fmt.Errorf("add-on %q: service is not running", id)
	}
	if p.asks == nil {
		p.asks = map[string]chan json.RawMessage{}
	}
	p.asks[reqID] = ch
	in := p.in
	s.mu.Unlock()
	defer func() {
		s.mu.Lock()
		delete(p.asks, reqID)
		s.mu.Unlock()
	}()
	select {
	case in <- line:
	default:
		return nil, fmt.Errorf("add-on %q: service is not reading its stdin", id)
	}
	select {
	case r := <-ch:
		if r == nil {
			return nil, fmt.Errorf("add-on %q: service stopped before it answered", id)
		}
		return r, nil
	case <-time.After(timeout):
		return nil, fmt.Errorf("add-on %q: no answer in %s", id, timeout)
	}
}

// Reporter is an add-on whose service reports the state of a source.
type Reporter struct {
	ID      string   `json:"id"`
	Sources []string `json:"sources"`
	Running bool     `json:"running"`
	State   string   `json:"state"` // ServiceStatus.State: starting / running / exited / …
}

// Reporters: the add-ons (switched on, with a service) that report the state of source.
func (s *Services) Reporters(source string) []Reporter {
	s.mu.Lock()
	defer s.mu.Unlock()
	var out []Reporter
	for id, p := range s.procs {
		if !contains(p.states, source) {
			continue
		}
		out = append(out, Reporter{ID: id, Sources: p.states, Running: p.in != nil, State: p.st.State})
	}
	return out
}

// SendPending sends a line to every running service that asked for "pending" (the pending line, on change).
func (s *Services) SendPending(line []byte) {
	s.mu.Lock()
	var ins []chan []byte
	var ids []string
	for id, p := range s.procs {
		if p.in != nil && p.spec.Pending {
			ins = append(ins, p.in)
			ids = append(ids, id)
		}
	}
	s.mu.Unlock()
	for i, in := range ins {
		select {
		case in <- line:
		default:
			s.log.Warn("addon service not reading stdin, dropped the pending list", "addon", ids[i])
		}
	}
}

// Broadcast sends a line to every running service. A service that is not keeping up loses it (logged).
func (s *Services) Broadcast(line []byte) {
	s.mu.Lock()
	var ins []chan []byte
	var ids []string
	for id, p := range s.procs {
		if p.in != nil {
			ins = append(ins, p.in)
			ids = append(ids, id)
		}
	}
	s.mu.Unlock()
	for i, in := range ins {
		select {
		case in <- line:
		default:
			s.log.Warn("addon service not reading stdin, dropped a line", "addon", ids[i])
		}
	}
}

func (s *Services) setStatus(p *svcProc, f func(st *ServiceStatus)) {
	s.mu.Lock()
	f(&p.st)
	st := p.st
	s.mu.Unlock()
	s.emit(p.id, st)
}

func (s *Services) emit(id string, st ServiceStatus) {
	if s.OnStatus != nil {
		s.OnStatus(id, st)
	}
}

// run keeps one service alive until p.stop: restart after it exits, backing off 1s → 2s → … → 1min, back to 1s once
// a run lasted a minute (a service that crashes at once shouldn't spin; one that crashed after an hour should be back fast).
func (s *Services) run(p *svcProc) {
	defer close(p.done)
	if p.spec.OnDemand {
		s.runOnDemand(p)
		return
	}
	backoff := time.Second
	for {
		started := time.Now()
		err := s.runOnce(p)
		select {
		case <-p.stop:
			return
		default:
		}
		if time.Since(started) > time.Minute {
			backoff = time.Second
		}
		msg := "exited"
		if err != nil {
			msg = err.Error()
		}
		s.log.Warn("addon service stopped, restarting", "addon", p.id, "err", msg, "in", backoff)
		s.setStatus(p, func(st *ServiceStatus) {
			st.State, st.PID, st.Error, st.Since = "exited", 0, msg, time.Now().UnixMilli()
			st.Restarts++
		})
		select {
		case <-p.stop:
			return
		case <-time.After(backoff):
		}
		backoff = min(backoff*2, time.Minute)
	}
}

// runOnDemand runs a service each time there is a message for it, until p.stop.
func (s *Services) runOnDemand(p *svcProc) {
	for {
		s.mu.Lock()
		empty := len(p.queue) == 0
		p.took = false
		s.mu.Unlock()
		if empty {
			select {
			case <-p.stop:
				return
			case <-p.woke:
			}
			continue
		}
		err := s.runOnce(p)
		select {
		case <-p.stop:
			return
		default:
		}
		// What came while it was exiting starts it again at once, but only after a run that ended well and took a
		// message: one that dies on the spot would be started over and over.
		s.mu.Lock()
		dropped := 0
		if err != nil || !p.took {
			dropped, p.queue = len(p.queue), nil
		}
		s.mu.Unlock()
		msg := ""
		if err != nil {
			msg = err.Error()
			s.log.Warn("addon service stopped, waiting for the next message", "addon", p.id, "err", msg, "dropped", dropped)
		} else {
			s.log.Info("addon service done, waiting for the next message", "addon", p.id, "dropped", dropped)
		}
		s.setStatus(p, func(st *ServiceStatus) {
			st.State, st.PID, st.Text, st.Links, st.Error, st.Since = "idle", 0, "", nil, msg, time.Now().UnixMilli()
		})
	}
}

func (s *Services) resolve(p *svcProc) (string, []string, error) {
	c := strings.NewReplacer("{os}", runtime.GOOS, "{arch}", runtime.GOARCH).Replace(p.spec.Command)
	if home, _ := os.UserHomeDir(); home != "" && (c == "~" || strings.HasPrefix(c, "~/")) {
		c = filepath.Join(home, c[1:])
	}
	if strings.ContainsRune(c, '/') || strings.ContainsRune(c, filepath.Separator) {
		if !filepath.IsAbs(c) {
			c = filepath.Join(p.dir, c)
		}
		if _, err := os.Stat(c); err != nil {
			if runtime.GOOS == "windows" && filepath.Ext(c) == "" {
				if _, err := os.Stat(c + ".exe"); err == nil {
					return c + ".exe", nil, nil
				}
			}
			return "", nil, fmt.Errorf("command %s not found", c)
		}
		return c, nil, nil
	}
	path, env, err := sysenv.LookCommand(c)
	if err != nil {
		return "", nil, fmt.Errorf("command %q not found on PATH", c)
	}
	return path, env, nil
}

func (s *Services) runOnce(p *svcProc) error {
	bin, need, err := s.resolve(p)
	if err != nil {
		return err
	}
	cmd := exec.Command(bin, p.spec.Args...)
	cmd.Dir = p.dir
	var env []string
	if s.Env != nil {
		env = s.Env()
	} else {
		env = os.Environ()
	}
	data := filepath.Join(s.dataDir, p.id)
	_ = os.MkdirAll(data, 0o700)
	env = append(env, "GERDR_ADDON="+p.id, "GERDR_ADDON_DIR="+p.dir, "GERDR_ADDON_DATA="+data)
	env = append(env, need...)
	for k, v := range p.spec.Env {
		env = append(env, k+"="+v)
	}
	cmd.Env = env
	setProcGroup(cmd)
	stdin, err := cmd.StdinPipe()
	if err != nil {
		return err
	}
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return err
	}
	tail := &tailWriter{}
	var logf io.WriteCloser = nopCloser{}
	if f, err := openRotated(filepath.Join(s.logDir, p.id+".log")); err == nil {
		logf = f
		fmt.Fprintf(f, "--- %s start %s %s\n", time.Now().Format(time.RFC3339), bin, strings.Join(p.spec.Args, " "))
	}
	defer logf.Close()
	cmd.Stderr = io.MultiWriter(logf, tail)
	if err := cmd.Start(); err != nil {
		return err
	}
	in := make(chan []byte, maxQueue)
	s.mu.Lock()
	p.in = in
	s.mu.Unlock()
	s.setStatus(p, func(st *ServiceStatus) {
		st.State, st.PID, st.Error, st.Text, st.Links, st.Routes, st.Scopes, st.Since = "running", cmd.Process.Pid, "", "", nil, nil, nil, time.Now().UnixMilli()
	})
	s.log.Info("addon service started", "addon", p.id, "cmd", bin, "pid", cmd.Process.Pid)

	// stdin: greeting first, then whatever arrives. Closing stdin is the "please exit" signal.
	stopWriting := make(chan struct{})
	written := make(chan struct{})
	go func() {
		defer close(written)
		defer stdin.Close()
		w := bufio.NewWriter(stdin)
		write := func(b []byte) bool {
			// Not append(b, '\n'): a broadcast gives every service the same slice, and they would write into it at once
			_, _ = w.Write(b)
			_ = w.WriteByte('\n')
			return w.Flush() == nil // reports an earlier error too
		}
		if s.Greeting != nil {
			for _, l := range s.Greeting(p.id) {
				if !write(l) {
					return
				}
			}
		}
		// Its settings right after the greeting (Sync sends them again when they change)
		line := s.settingsLine(p.id)
		s.mu.Lock()
		p.settings = string(line)
		s.mu.Unlock()
		if !write(line) {
			return
		}
		if p.spec.Pending && s.PendingLine != nil {
			if !write(s.PendingLine()) {
				return
			}
		}
		for {
			// Only an onDemand service has any
			for b := s.next(p); b != nil; b = s.next(p) {
				if !write(b) {
					s.mu.Lock()
					p.queue = append([][]byte{b}, p.queue...) // it never got it
					s.mu.Unlock()
					return
				}
				s.mu.Lock()
				p.took = true
				s.mu.Unlock()
			}
			select {
			case <-stopWriting:
				return
			case <-p.woke:
			case b := <-in:
				if !write(b) {
					return
				}
			}
		}
	}()

	readDone := make(chan struct{})
	go func() {
		defer close(readDone)
		s.readStdout(p, stdout)
	}()

	exited := make(chan error, 1)
	go func() {
		<-readDone // Wait closes stdout; read it to the end first
		exited <- cmd.Wait()
	}()

	var werr error
	select {
	case werr = <-exited:
	case <-p.stop:
		close(stopWriting) // EOF on stdin: the service closes its device and exits
		select {
		case werr = <-exited:
		case <-time.After(3 * time.Second):
			terminate(cmd)
			select {
			case werr = <-exited:
			case <-time.After(2 * time.Second):
				killGroup(cmd)
				werr = <-exited
			}
		}
	}
	s.mu.Lock()
	p.in = nil
	// Its routes end with it: agents started from now on talk to the API directly again (sessions with a process
	// pointed at it restart before their next turn, as Fingerprint changes).
	p.st.Routes = nil
	for k, ch := range p.asks {
		select {
		case ch <- nil:
		default:
		}
		delete(p.asks, k)
	}
	s.mu.Unlock()
	select {
	case <-stopWriting:
	default:
		close(stopWriting)
	}
	<-written // or it could take a message meant for the next run; Wait closed the pipe, so it isn't stuck in a write
	if werr == nil {
		return nil
	}
	if t := tail.String(); t != "" {
		return fmt.Errorf("%v\n%s", werr, t)
	}
	return werr
}

func (s *Services) readStdout(p *svcProc, r io.Reader) {
	sc := bufio.NewScanner(r)
	sc.Buffer(make([]byte, 64*1024), 4<<20)
	for sc.Scan() {
		line := sc.Bytes()
		var m struct {
			Type   string            `json:"type"`
			Text   string            `json:"text"`
			Links  map[string]string `json:"links"`
			Data   json.RawMessage   `json:"data"`
			Event  json.RawMessage   `json:"event"`
			ReqID  string            `json:"reqId"`
			ID     string            `json:"id"`
			Routes []Route           `json:"routes"`
			Scopes []Scope           `json:"scopes"`
			Error  string            `json:"error"`

			Providers []native.Provider `json:"providers"`
		}
		if json.Unmarshal(line, &m) != nil || m.Type == "" {
			s.log.Info("addon service", "addon", p.id, "stdout", string(line))
			continue
		}
		switch m.Type {
		case "status":
			// Only http(s): the UI opens them from a link, and a javascript: URL there would run in gerdr's page
			var links map[string]string
			for k, u := range m.Links {
				if strings.HasPrefix(u, "http://") || strings.HasPrefix(u, "https://") {
					if links == nil {
						links = map[string]string{}
					}
					links[k] = u
				}
			}
			s.setStatus(p, func(st *ServiceStatus) {
				st.Text = m.Text
				if m.Links != nil {
					st.Links = links
				}
			})
		case "message":
			if s.OnMessage != nil {
				data := m.Data
				if len(data) == 0 {
					data = json.RawMessage("null")
				}
				s.OnMessage(p.id, append(json.RawMessage(nil), data...))
			}
		case "event":
			if s.OnEvent != nil && len(m.Event) > 0 {
				s.OnEvent(p.id, append(json.RawMessage(nil), m.Event...))
			}
		case "handled":
			// m.Event is the event's id here, a JSON string
			var evID string
			if json.Unmarshal(m.Event, &evID) != nil || evID == "" {
				s.log.Warn("addon service: handled without an event id", "addon", p.id)
			} else if !p.spec.Receipts {
				s.log.Warn("addon service: handled ignored, its addon.json service has no \"receipts\": true", "addon", p.id)
			} else if s.OnHandled != nil {
				s.OnHandled(p.id, evID, m.Error, append(json.RawMessage(nil), m.Data...))
			}
		case "state", "error":
			// The answer to a get goes to whoever asked; a state without one was noticed by the service itself
			if m.ID != "" {
				s.mu.Lock()
				ch := p.asks[m.ID]
				s.mu.Unlock()
				if ch != nil {
					select {
					case ch <- append(json.RawMessage(nil), line...):
					default:
					}
				}
			} else if m.Type == "state" && s.OnState != nil {
				s.OnState(p.id, append(json.RawMessage(nil), line...))
			}
		case "scopes":
			sc := cleanScopes(m.Scopes)
			s.setStatus(p, func(st *ServiceStatus) { st.Scopes = sc })
		case "routes":
			if !p.spec.Routes {
				s.log.Warn("addon service: routes refused, its addon.json service has no \"routes\": true", "addon", p.id)
				continue
			}
			routes, bad := cleanRoutes(m.Routes)
			for _, b := range bad {
				s.log.Warn("addon service: route refused", "addon", p.id, "route", b)
			}
			s.setStatus(p, func(st *ServiceStatus) { st.Routes = routes })
		case "models":
			if !p.spec.Models {
				s.log.Warn("addon service: models refused, its addon.json service has no \"models\": true", "addon", p.id)
				continue
			}
			ps, bad := cleanProviders(m.Providers)
			if len(bad) > 0 {
				s.log.Warn("addon service: providers refused (id, baseUrl or models)", "addon", p.id, "providers", bad)
			}
			s.mu.Lock()
			same := reflect.DeepEqual(ps, p.providers)
			s.mu.Unlock()
			if same {
				continue
			}
			s.setStatus(p, func(st *ServiceStatus) { p.providers, st.Providers = ps, publicProviders(ps) })
			if s.OnModels != nil {
				s.OnModels()
			}
		case "answer":
			err := fmt.Errorf("add-on %q may not answer: its addon.json service has no \"pending\": true", p.id)
			if p.spec.Pending && s.OnAnswer != nil {
				err = s.OnAnswer(p.id, append(json.RawMessage(nil), line...))
			}
			reply := map[string]any{"type": "answered", "reqId": m.ReqID}
			if err != nil {
				reply["error"] = err.Error()
				s.log.Info("addon service: answer refused", "addon", p.id, "err", err)
			}
			b, _ := json.Marshal(reply)
			s.mu.Lock()
			in := p.in
			s.mu.Unlock()
			if in != nil {
				select {
				case in <- b:
				default:
				}
			}
		default:
			s.log.Info("addon service: unknown message type", "addon", p.id, "type", m.Type)
		}
	}
	// Drain anything after an over-long line so the process doesn't block writing to a full pipe.
	_, _ = io.Copy(io.Discard, r)
}

// tailWriter keeps the last few lines of stderr: the reason shown when a service dies.
type tailWriter struct {
	mu  sync.Mutex
	buf []byte
}

const tailMax = 2000

func (t *tailWriter) Write(b []byte) (int, error) {
	t.mu.Lock()
	defer t.mu.Unlock()
	t.buf = append(t.buf, b...)
	if len(t.buf) > tailMax {
		t.buf = t.buf[len(t.buf)-tailMax:]
	}
	return len(b), nil
}

func (t *tailWriter) String() string {
	t.mu.Lock()
	defer t.mu.Unlock()
	return strings.TrimSpace(string(t.buf))
}

type nopCloser struct{}

func (nopCloser) Write(b []byte) (int, error) { return len(b), nil }
func (nopCloser) Close() error                { return nil }

// openRotated appends to path; past 2MB the file moves to path.1 first (one old file kept).
func openRotated(path string) (*os.File, error) {
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return nil, err
	}
	if st, err := os.Stat(path); err == nil && st.Size() > 2<<20 {
		_ = os.Rename(path, path+".1")
	}
	return os.OpenFile(path, os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o600)
}

// Scope is one part of what an add-on emits that a subscriber may take alone: a key pattern, and what to call it.
// The email add-on's are its mailboxes ("me@example.com/*"), so a project's panel offers "only this mailbox" as a
// choice instead of asking the person to write a pattern. The service knows them (they live in its settings), so it
// reports them at run time rather than in addon.json.
type Scope struct {
	Kind  string `json:"kind,omitempty"` // which of its emitted kinds; "" = all of them
	Key   string `json:"key"`            // a key pattern, * allowed (events.MatchKey)
	Title string `json:"title,omitempty"`
}

func cleanScopes(in []Scope) []Scope {
	var out []Scope
	for _, sc := range in {
		sc.Kind, sc.Key, sc.Title = strings.TrimSpace(sc.Kind), strings.TrimSpace(sc.Key), strings.TrimSpace(sc.Title)
		if sc.Key == "" || len(sc.Key) > 500 || len(sc.Kind) > 64 || len(sc.Title) > 200 || len(out) >= 100 {
			continue
		}
		out = append(out, sc)
	}
	return out
}

// Scoped adds the scopes each add-on's service reported to the sources it declares (Manager.Emits), for the catalog.
func Scoped(list []events.Source, status func(id string) *ServiceStatus) []events.Source {
	for i := range list {
		if list[i].Addon == "" {
			continue
		}
		st := status(list[i].Addon)
		if st == nil {
			continue
		}
		_, kind, _ := strings.Cut(list[i].On, "/")
		for _, sc := range st.Scopes {
			if sc.Kind == "" || sc.Kind == kind {
				list[i].Scopes = append(list[i].Scopes, events.Scope{Key: sc.Key, Title: sc.Title})
			}
		}
	}
	return list
}
