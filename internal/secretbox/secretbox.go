// Package secretbox keeps secrets an agent uses without reading them (docs/dev/SECRETS.md): a value comes from a web
// page (`gerdr browser copy-secret`) or from the person (a card with password fields: `gerdr secret ask`, a panel's
// own), is kept in memory under a name, and goes where the agent writes {{secret:name}}: a field on a page, a command
// (`gerdr secret run`), and through a command into Gerdr's own settings. The agent gets names, never values, and what
// it reads back has them taken out (Redact).
//
// It keeps secrets out of the conversation, and so out of the transcript and the model provider's logs. It is no
// sandbox: an agent set on reading one can, it runs as the same user.
package secretbox

import (
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/url"
	"path/filepath"
	"regexp"
	"slices"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/gerdr-dev/gerdr/internal/i18n"
)

const (
	// TTL: long enough to come back after a person approved something, not for good
	TTL = 12 * time.Hour
	// minLine: a shorter line of a value of several ("}", "EOF") is ordinary text. A whole value has no minimum: a PIN
	// or a short password is one too, and left in, nobody is told it was shown
	minLine = 6
	// minOnPage: Box.Redactor works on every page every conversation reads, where "1" or "42" would garble everything
	minOnPage = 4
)

var (
	nameRE = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$`)
	refRE  = regexp.MustCompile(`\{\{\s*secret:([^{}\s]+)\s*\}\}`)
)

type entry struct {
	value string
	uses  []string // where it may go, said before it was read: "console.example.com", "cmd:gh"
	at    time.Time
}

type key struct{ owner, name string }

// Box holds them. The zero value is ready.
type Box struct {
	mu       sync.Mutex
	held     map[key]entry
	answered map[key]Answer // cards the person filled in (owner, the card's ref)
}

// Answer: what the person did with a card: the names saved and the ones left empty.
type Answer struct {
	Saved []string `json:"saved"`
	Empty []string `json:"empty"`
}

// Info is a held secret without its value.
type Info struct {
	Name    string   `json:"name"`
	For     []string `json:"for"`
	Expires int64    `json:"expires"` // ms
}

// Uses checks and tidies where a secret may go: a host (with a port when it has one), or cmd:<program>.
func Uses(in []string) ([]string, error) {
	var out []string
	for _, s := range in {
		s = strings.TrimSpace(s)
		if s == "" {
			continue
		}
		if c, ok := strings.CutPrefix(s, "cmd:"); ok {
			if c == "" || strings.ContainsAny(c, "/\\ \t") {
				return nil, fmt.Errorf(i18n.S("%q：cmd: 后面写程序名，如 cmd:gh", "%q: cmd: takes a program's name, like cmd:gh"), s)
			}
			out = append(out, s)
			continue
		}
		h := Host(s)
		if h == "" {
			return nil, fmt.Errorf(i18n.S("%q 不是主机名（如 console.example.com），也不是 cmd:<程序>", "%q is neither a host (like console.example.com) nor cmd:<program>"), s)
		}
		out = append(out, h)
	}
	if len(out) == 0 {
		return nil, errors.New(i18n.S("要先说明密钥会用在哪（--for 主机名 或 cmd:<程序>，可以几个）", "Say first where the secret will go (--for <host> or cmd:<program>, several allowed)"))
	}
	return out, nil
}

// Host: the host (with a port when it has one) of a URL, or of what a person writes for one.
func Host(s string) string {
	s = strings.ToLower(strings.TrimSpace(s))
	if !strings.Contains(s, "://") {
		s = "https://" + s
	}
	u, err := url.Parse(s)
	if err != nil {
		return ""
	}
	return u.Host
}

// Command: the use a command line's program is.
func Command(program string) string {
	return "cmd:" + strings.TrimSuffix(filepath.Base(program), ".exe")
}

func CheckName(name string) error {
	if !nameRE.MatchString(name) {
		return fmt.Errorf(i18n.S("密钥的名字只能用字母、数字、_ . -：%q", "A secret's name is letters, digits, _ . -: %q"), name)
	}
	return nil
}

// Keep stores a value; one of the same name is replaced. uses: from Uses.
func (b *Box) Keep(owner, name, value string, uses []string) error {
	if err := CheckName(name); err != nil {
		return err
	}
	if value == "" {
		return errors.New("empty secret")
	}
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.held == nil {
		b.held = map[key]entry{}
	}
	b.held[key{owner, name}] = entry{value, uses, time.Now()}
	return nil
}

// Allow lets held secrets go to more places (from Uses), once the person agreed to them: all of the names, or none when
// one isn't there. They still expire when they would have.
func (b *Box) Allow(owner string, names, uses []string) error {
	b.mu.Lock()
	defer b.mu.Unlock()
	b.dropExpired()
	for _, n := range names {
		if _, ok := b.held[key{owner, n}]; !ok {
			return notHeld(n)
		}
	}
	for _, n := range names {
		e := b.held[key{owner, n}]
		all := slices.Clone(e.uses) // the slice is shared by the secrets of one card
		for _, u := range uses {
			if !slices.Contains(all, u) {
				all = append(all, u)
			}
		}
		e.uses = all
		b.held[key{owner, n}] = e
	}
	return nil
}

func notHeld(name string) error {
	return fmt.Errorf(i18n.S("这个对话没有叫 %q 的密钥（保存 12 小时，Gerdr 重启后也会清掉）：重新取一次", "This conversation has no secret called %q (kept 12 hours, and not across a Gerdr restart): get it again"), name)
}

func (b *Box) dropExpired() {
	for k, e := range b.held {
		if time.Since(e.at) > TTL {
			delete(b.held, k)
		}
	}
}

// Get returns a value for one use, refused when the secret isn't for it.
func (b *Box) Get(owner, name, use string) (string, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	b.dropExpired()
	e, ok := b.held[key{owner, name}]
	if !ok {
		return "", notHeld(name)
	}
	if !slices.Contains(e.uses, use) {
		return "", fmt.Errorf(i18n.S("密钥 %q 只能用在 %s，这里是 %s。要多用一处，请用户同意：gerdr secret allow %s --for %s", "The secret %q may only go to %s; this is %s. For one more place, ask the user: gerdr secret allow %s --for %s"), name, strings.Join(e.uses, ", "), use, name, use)
	}
	return e.value, nil
}

func (b *Box) List(owner string) []Info {
	b.mu.Lock()
	defer b.mu.Unlock()
	b.dropExpired()
	out := []Info{}
	for k, e := range b.held {
		if k.owner == owner {
			out = append(out, Info{k.name, e.uses, e.at.Add(TTL).UnixMilli()})
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Name < out[j].Name })
	return out
}

func (b *Box) Remove(owner, name string) bool {
	b.mu.Lock()
	defer b.mu.Unlock()
	_, ok := b.held[key{owner, name}]
	delete(b.held, key{owner, name})
	return ok
}

// SetAnswer / Answered: a card stays answered when the chat is loaded again. In memory like the values: after a restart
// they are gone, and the card is open to be filled in again.
func (b *Box) SetAnswer(owner, ref string, a Answer) {
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.answered == nil {
		b.answered = map[key]Answer{}
	}
	b.answered[key{owner, ref}] = a
}

func (b *Box) Answered(owner, ref string) (Answer, bool) {
	b.mu.Lock()
	defer b.mu.Unlock()
	a, ok := b.answered[key{owner, ref}]
	return a, ok
}

// Names: the secrets s refers to with {{secret:name}}, each once.
func Names(s string) []string {
	var out []string
	for _, m := range refRE.FindAllStringSubmatch(s, -1) {
		if !slices.Contains(out, m[1]) {
			out = append(out, m[1])
		}
	}
	return out
}

// Expand puts values in for {{secret:name}}.
func Expand(s string, get func(name string) (string, error)) (string, error) {
	var err error
	out := refRE.ReplaceAllStringFunc(s, func(m string) string {
		v, e := get(refRE.FindStringSubmatch(m)[1])
		if e != nil && err == nil {
			err = e
		}
		return v
	})
	if err != nil {
		return "", err
	}
	return out, nil
}

// ---------- taking them out of what an agent gets ----------

// Redactor finds secrets in text.
type Redactor struct{ parts []part }

type part struct{ text, name string }

// Redactor covers every secret held, whoever's.
func (b *Box) Redactor() *Redactor {
	b.mu.Lock()
	defer b.mu.Unlock()
	b.dropExpired()
	r := &Redactor{}
	for k, e := range b.held {
		if len(e.value) >= minOnPage {
			r.Add(k.name, e.value)
		}
	}
	r.sort()
	return r
}

// NewRedactor covers these (name → value).
func NewRedactor(values map[string]string) *Redactor {
	r := &Redactor{}
	for n, v := range values {
		r.Add(n, v)
	}
	r.sort()
	return r
}

// longest first: one secret may begin or contain another
func (r *Redactor) sort() {
	sort.Slice(r.parts, func(i, j int) bool { return len(r.parts[i].text) > len(r.parts[j].text) })
}

func (r *Redactor) Add(name, value string) {
	add := func(s string) { r.parts = append(r.parts, part{s, name}) }
	if value == "" {
		return
	}
	// a Kubernetes secret, printed back; with the line break `echo` puts after it
	add(base64.StdEncoding.EncodeToString([]byte(value)))
	add(base64.StdEncoding.EncodeToString([]byte(value + "\n")))
	// a page collapses line breaks, so a key of several lines is looked for line by line
	lines := strings.Split(strings.TrimSpace(value), "\n")
	for _, line := range lines {
		line = strings.TrimSpace(line)
		if line == "" || len(lines) > 1 && len(line) < minLine {
			continue
		}
		add(line)
		j, _ := json.Marshal(line)
		if s := string(j[1 : len(j)-1]); s != line {
			add(s)
		}
		if s := url.QueryEscape(line); s != line {
			add(s)
		}
	}
}

func mark(name string) string { return "[secret:" + name + "]" }

// Text takes them out of s, also where only the beginning of one is there: a page's outline cuts long text off.
func (r *Redactor) Text(s string) string {
	for _, p := range r.parts {
		s = cut(s, p)
	}
	return s
}

func cut(s string, p part) string {
	head := p.text
	if len(head) > 16 {
		head = head[:12]
	}
	var sb strings.Builder
	for {
		i := strings.Index(s, head)
		if i < 0 {
			sb.WriteString(s)
			return sb.String()
		}
		n := len(head)
		for n < len(p.text) && i+n < len(s) && s[i+n] == p.text[n] {
			n++
		}
		sb.WriteString(s[:i] + mark(p.name))
		s = s[i+n:]
	}
}

// Writer takes them out of a stream on its way to w. Only what may be the beginning of one is held back, so a prompt
// or a progress line still shows at once. Close writes what is left.
func (r *Redactor) Writer(w io.Writer) io.WriteCloser { return &writer{r: r, w: w} }

type writer struct {
	r   *Redactor
	w   io.Writer
	buf []byte
}

func (w *writer) Write(p []byte) (int, error) {
	s := string(append(w.buf, p...))
	var out strings.Builder
	for len(s) > 0 {
		// the first match, the longest one there
		at, hit := -1, part{}
		for _, x := range w.r.parts {
			if i := strings.Index(s, x.text); i >= 0 && (at < 0 || i < at) {
				at, hit = i, x
			}
		}
		hold := len(s)
		for _, x := range w.r.parts {
			for n := min(len(x.text)-1, len(s)); n > 0; n-- {
				if strings.HasSuffix(s, x.text[:n]) {
					hold = min(hold, len(s)-n)
					break
				}
			}
		}
		if at < 0 || hold <= at { // hold == at: a longer one may be on its way there
			out.WriteString(s[:hold])
			s = s[hold:]
			break
		}
		out.WriteString(s[:at] + mark(hit.name))
		s = s[at+len(hit.text):]
	}
	w.buf = []byte(s)
	if out.Len() > 0 {
		if _, err := io.WriteString(w.w, out.String()); err != nil {
			return 0, err
		}
	}
	return len(p), nil
}

func (w *writer) Close() error {
	s := w.r.Text(string(w.buf))
	w.buf = nil
	_, err := io.WriteString(w.w, s)
	return err
}
