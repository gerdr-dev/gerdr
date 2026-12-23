package chromeext

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"sync"
	"time"

	"github.com/gerdr-dev/gerdr/internal/i18n"
)

// Capture keeps the answers a page's own scripts got (fetch / XHR), for a program that reads a site through what it
// loads instead of through its HTML: a list's JSON has the numbers and dates the page rounds. `gerdr browser network`
// lists requests after the fact, but Chrome drops their bodies once the page moves on; this takes each body as it
// finishes loading.
type Capture struct {
	t    *Tab
	stop func()

	mu       sync.Mutex
	patterns []string
	pending  map[string]*Captured // by request id, until its body is there
	got      []*Captured
	wake     chan struct{}
	gone     bool
}

// Captured is one answer.
type Captured struct {
	URL    string `json:"url"`
	Status int    `json:"status"`
	Text   string `json:"text"`
}

// captureMax: the most answers kept (a page polling for an hour), the oldest go first.
const captureMax = 500

// Capture starts keeping answers of page id; nothing is kept before the first Listen. Close it when done.
func (b *Bridge) Capture(id int) (*Capture, error) {
	t, err := b.tab(id)
	if err != nil {
		return nil, err
	}
	c := &Capture{t: t, pending: map[string]*Captured{}, wake: make(chan struct{})}
	c.stop = t.watch.add(c.event)
	return c, nil
}

func (c *Capture) Close() { c.stop() }

// Listen keeps the answers from addresses containing pattern, from now on.
func (c *Capture) Listen(pattern string) {
	c.mu.Lock()
	c.patterns = append(c.patterns, pattern)
	c.mu.Unlock()
}

func (c *Capture) event(method string, params json.RawMessage) {
	switch method {
	case "Network.responseReceived":
		var p struct {
			RequestID string `json:"requestId"`
			Type      string `json:"type"`
			Response  struct {
				URL    string `json:"url"`
				Status int    `json:"status"`
			} `json:"response"`
		}
		if json.Unmarshal(params, &p) != nil || (p.Type != "XHR" && p.Type != "Fetch") {
			return
		}
		c.mu.Lock()
		for _, pat := range c.patterns {
			if strings.Contains(p.Response.URL, pat) {
				c.pending[p.RequestID] = &Captured{URL: p.Response.URL, Status: p.Response.Status}
				break
			}
		}
		c.mu.Unlock()
	case "Network.loadingFinished", "Network.loadingFailed":
		var p struct {
			RequestID string `json:"requestId"`
		}
		if json.Unmarshal(params, &p) != nil {
			return
		}
		c.mu.Lock()
		r := c.pending[p.RequestID]
		delete(c.pending, p.RequestID)
		c.mu.Unlock()
		if r == nil || method == "Network.loadingFailed" {
			return
		}
		// events arrive on the connection's reader: asking for the body here would wait for itself
		go c.body(p.RequestID, r)
	case "gerdr.gone":
		c.mu.Lock()
		c.gone = true
		c.signal()
		c.mu.Unlock()
	case "Page.javascriptDialogOpening":
		// "Leave this site?": a program that sends the page elsewhere means to leave, and the load would hang on the
		// question. What a site itself asks (alert, confirm) is left for the program to answer
		var p struct {
			Type string `json:"type"`
		}
		if json.Unmarshal(params, &p) == nil && p.Type == "beforeunload" {
			go func() {
				ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
				defer cancel()
				_, _ = c.t.sendBg(ctx, "Page.handleJavaScriptDialog", json.RawMessage(`{"accept":true}`))
			}()
		}
	}
}

func (c *Capture) body(id string, r *Captured) {
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	p, _ := json.Marshal(map[string]any{"requestId": id})
	raw, err := c.t.sendBg(ctx, "Network.getResponseBody", p)
	if err != nil {
		return // the page moved on before it was read
	}
	var b struct {
		Body          string `json:"body"`
		Base64Encoded bool   `json:"base64Encoded"`
	}
	if json.Unmarshal(raw, &b) != nil {
		return
	}
	r.Text = b.Body
	if b.Base64Encoded {
		if d, err := base64.StdEncoding.DecodeString(b.Body); err == nil {
			r.Text = string(d)
		}
	}
	c.mu.Lock()
	c.got = append(c.got, r)
	if n := len(c.got) - captureMax; n > 0 {
		c.got = append([]*Captured(nil), c.got[n:]...)
	}
	c.signal()
	c.mu.Unlock()
}

// signal wakes Responses; c.mu held.
func (c *Capture) signal() {
	close(c.wake)
	c.wake = make(chan struct{})
}

// Responses are the answers kept so far from addresses containing pattern, oldest first, once there are min of them
// (0: whatever there is).
func (c *Capture) Responses(ctx context.Context, pattern string, min int, timeout time.Duration) ([]Captured, error) {
	if timeout <= 0 {
		timeout = 30 * time.Second
	}
	late := time.NewTimer(timeout)
	defer late.Stop()
	for {
		c.mu.Lock()
		if len(c.patterns) == 0 {
			c.mu.Unlock()
			return nil, fmt.Errorf("nothing is being listened to: call listen(%q) before the page asks for it", pattern)
		}
		out := []Captured{}
		for _, r := range c.got {
			if strings.Contains(r.URL, pattern) {
				out = append(out, *r)
			}
		}
		wake, gone := c.wake, c.gone
		c.mu.Unlock()
		if len(out) >= min {
			return out, nil
		}
		if gone {
			return nil, errors.New(i18n.S("页面已经关了", "the page was closed"))
		}
		select {
		case <-wake:
		case <-late.C:
			return nil, fmt.Errorf(i18n.S("等了 %v，只收到 %d 条地址含「%s」的响应（要 %d 条）", "waited %v and got %d response(s) with %q in the address (needed %d)"), timeout, len(out), pattern, min)
		case <-ctx.Done():
			return nil, ctx.Err()
		}
	}
}
