package server

import (
	"bytes"
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"time"

	"github.com/gerdr-dev/gerdr/internal/auth"
	"github.com/gerdr-dev/gerdr/internal/config"
	"github.com/gerdr-dev/gerdr/internal/i18n"
)

// Notifications for the iPhone App (docs/dev/IOS.md "Notifications"). iOS suspends an App in the background, so it
// can't hold a long poll like the Android App (appwatch.go). The one way in is Apple's push, which takes only what is
// signed with the App maker's key, and that key can't be on every user's computer. So a notice goes
//
//	this computer → push relay (dialhome's /connect/push, on the Connect server) → Apple → the phone
//
// sealed with a key only this computer and that phone have: the relay and Apple see that there is a notice, for which
// phone and how long it is. No Connect sign-in is needed for it.
//
//	GET    /api/app/push        {on}: does this device get notices
//	POST   /api/app/push        {token, key, lang}: the App registers (auth.Push); it does so at every start
//	DELETE /api/app/push        it no longer wants them
//	POST   /api/app/push/test   send one now and say how it went; ?device=<id> for another one (gerdr remote)
//
// Which notices there are is decided in one place for both Apps: pushLoop reads the ring the Android App polls.
//
// Off for now, in the App (GERDR_PUSH in ios/Config.xcconfig, docs/dev/todo/ios-push.md): no phone registers, so
// nothing is sent.

// pushNotice is what the phone finds in the box (ios/Shared/Notice.swift, which words it in the phone's language).
type pushNotice struct {
	// appNotice's waiting | done | error; verify: this phone gets no more until it has verified again; test
	Status  string `json:"status"`
	Session string `json:"session,omitempty"`
	Agent   string `json:"agent,omitempty"`
	Title   string `json:"title,omitempty"`
	Text    string `json:"text,omitempty"`
}

var (
	// errPushGone: Apple no longer takes the phone's token (the App was deleted, or it isn't the relay's App)
	errPushGone = errors.New("push: gone")
	// errPushRefused: sending the same thing again won't help
	errPushRefused = errors.New("push: refused")

	pushClient = &http.Client{Timeout: 20 * time.Second}
	// pushRetry: a computer that just woke up has no network for a moment
	pushRetry = []time.Duration{3 * time.Second, 15 * time.Second}
)

func (s *Server) appPushRoutes(mux *http.ServeMux) {
	device := func(w http.ResponseWriter, r *http.Request) string {
		id := s.myDevice(r)
		if id == "" {
			httpError(w, http.StatusConflict, i18n.S("只有配过对的手机用得上", "Only for a paired phone"))
		}
		return id
	}
	mux.HandleFunc("GET /api/app/push", func(w http.ResponseWriter, r *http.Request) {
		if id := device(w, r); id != "" {
			writeJSON(w, map[string]any{"on": s.pushDevice(id) != nil})
		}
	})
	mux.HandleFunc("POST /api/app/push", func(w http.ResponseWriter, r *http.Request) {
		var p auth.Push
		if err := decode(r, &p); err != nil {
			httpError(w, http.StatusBadRequest, err.Error())
			return
		}
		id := device(w, r)
		if id == "" {
			return
		}
		if _, err := s.Remote.Auth.SetPush(id, &p); err != nil {
			httpError(w, http.StatusBadRequest, err.Error())
			return
		}
		writeJSON(w, map[string]any{"on": true})
	})
	mux.HandleFunc("DELETE /api/app/push", func(w http.ResponseWriter, r *http.Request) {
		if id := device(w, r); id != "" {
			_, _ = s.Remote.Auth.SetPush(id, nil)
			writeJSON(w, map[string]any{"on": false})
		}
	})
	mux.HandleFunc("POST /api/app/push/test", func(w http.ResponseWriter, r *http.Request) {
		id := r.URL.Query().Get("device")
		if id == "" {
			if id = device(w, r); id == "" {
				return
			}
		}
		p := s.pushDevice(id)
		if p == nil {
			httpError(w, http.StatusNotFound, i18n.S("这台设备没开通知：在它的 App 里打开（设置 → 通知）", "This device has no notifications on: turn them on in its App (Settings → Notifications)"))
			return
		}
		if err := s.sendPush(r.Context(), id, p, pushNotice{Status: "test"}); err != nil {
			httpError(w, http.StatusBadGateway, pushProblem(err))
			return
		}
		writeJSON(w, map[string]any{"ok": true})
	})
}

func (s *Server) pushDevice(id string) *auth.Push {
	for _, d := range s.Remote.Auth.PushDevices() {
		if d.ID == id {
			return d.Push
		}
	}
	return nil
}

// pushLoop passes on every notice the watch makes, as an Android App on the long poll would get them.
func (s *Server) pushLoop() {
	w := &s.appWatch
	var since int64
	told := map[string]bool{} // devices that know they have to verify first
	for {
		w.mu.Lock()
		bell := w.bell
		var out []appNotice
		for _, n := range w.notices {
			if n.Seq > since {
				out = append(out, n)
			}
		}
		since = w.seq
		w.mu.Unlock()
		for _, n := range out {
			s.pushOut(n, told)
		}
		if len(out) == 0 {
			<-bell
		}
	}
}

func (s *Server) pushOut(a appNotice, told map[string]bool) {
	if s.Remote == nil {
		return
	}
	for _, d := range s.Remote.Auth.PushDevices() {
		n := pushNotice{Status: a.Status, Session: a.Session, Agent: a.Agent, Title: a.Title, Text: a.Text}
		// A device due to verify again is shown nothing of what is on this computer, notices included; the Android
		// App's poll gets a 401 then and says so once. Same here.
		if s.reauthNeeded(s.Remote.Auth.IdentByID(d.ID)) {
			if told[d.ID] {
				continue
			}
			told[d.ID] = true
			n = pushNotice{Status: "verify"}
		} else {
			delete(told, d.ID)
		}
		err := s.sendPush(context.Background(), d.ID, d.Push, n)
		for _, wait := range pushRetry {
			if err == nil || errors.Is(err, errPushGone) || errors.Is(err, errPushRefused) {
				break
			}
			time.Sleep(wait)
			err = s.sendPush(context.Background(), d.ID, d.Push, n)
		}
		if err != nil && s.Log != nil {
			s.Log.Warn("push: not sent", "device", d.ID, "err", err)
		}
	}
}

func (s *Server) sendPush(ctx context.Context, device string, p *auth.Push, n pushNotice) error {
	box, err := sealNotice(p.Key, n)
	if err != nil {
		return err
	}
	in := map[string]string{"token": p.Token, "box": box, "lang": p.Lang}
	if n.Session != "" {
		// One notice per conversation on the phone, the newest. The relay sees this, so it is a keyed hash of the id
		h := hmac.New(sha256.New, p.Key)
		h.Write([]byte("session\n" + n.Session))
		in["collapse"] = hex.EncodeToString(h.Sum(nil)[:16])
	}
	b, _ := json.Marshal(in)
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, config.ConnectServer()+"/connect/push", bytes.NewReader(b))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")
	res, err := pushClient.Do(req)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	var out struct{ Error string }
	_ = json.NewDecoder(io.LimitReader(res.Body, 4<<10)).Decode(&out)
	switch {
	case res.StatusCode == http.StatusOK:
		return nil
	case res.StatusCode == http.StatusGone:
		s.Remote.Auth.DropPush(device, p.Token)
		return errPushGone
	case res.StatusCode < 500 && res.StatusCode != http.StatusTooManyRequests:
		return fmt.Errorf("%w: %d %s", errPushRefused, res.StatusCode, out.Error)
	}
	return fmt.Errorf("push relay: %d %s", res.StatusCode, out.Error)
}

// pushProblem words a failed test for the person who asked for it.
func pushProblem(err error) string {
	if errors.Is(err, errPushGone) {
		return i18n.S("苹果说这台手机收不了了（App 删过、或者不是官方打包的）：重新打开 App 会再登记一次", "Apple says this phone no longer takes them (the App was deleted, or isn't the official build); opening the App registers it again")
	}
	return i18n.S("没发出去：", "Not sent: ") + err.Error()
}

// sealNotice: AES-256-GCM, nonce first, as CryptoKit's AES.GCM.SealedBox(combined:) reads it. Cut to what a
// notification shows; Apple takes 4096 bytes in all, and the relay refuses a box over 3700.
func sealNotice(key []byte, n pushNotice) (string, error) {
	n.Title, n.Text = cutRunes(n.Title, 120), cutRunes(n.Text, 300)
	plain, err := json.Marshal(n)
	if err != nil {
		return "", err
	}
	c, err := aes.NewCipher(key)
	if err != nil {
		return "", err
	}
	g, err := cipher.NewGCM(c)
	if err != nil {
		return "", err
	}
	nonce := make([]byte, g.NonceSize())
	if _, err := rand.Read(nonce); err != nil {
		return "", err
	}
	return base64.StdEncoding.EncodeToString(g.Seal(nonce, nonce, plain, nil)), nil
}

func cutRunes(s string, n int) string {
	if r := []rune(s); len(r) > n {
		return string(r[:n]) + "…"
	}
	return s
}
