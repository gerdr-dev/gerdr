package server

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/gerdr-dev/gerdr/internal/auth"
	"github.com/gerdr-dev/gerdr/internal/hub"
	"github.com/gerdr-dev/gerdr/internal/i18n"
)

// A voice connection lives in the browser. Keep its replies off the session log
// and deliver them only to the device actually on the call.
type voiceReply struct {
	Text  string `json:"text,omitempty"`
	Final bool   `json:"final,omitempty"`
	Kind  string `json:"kind,omitempty"`
}

type voiceDelivery struct {
	voiceReply
	written chan error
}

type voiceListener struct {
	replies chan voiceDelivery
	done    chan struct{}
}

type voiceListeners struct {
	mu        sync.Mutex
	bySession map[string]*voiceListener
}

func (s *Server) listenVoiceReplies(w http.ResponseWriter, r *http.Request) {
	session := r.PathValue("id")
	if _, err := s.Hub.Session(session); err != nil {
		httpError(w, http.StatusNotFound, err.Error())
		return
	}

	listener := &voiceListener{replies: make(chan voiceDelivery), done: make(chan struct{})}
	s.voice.mu.Lock()
	if s.voice.bySession[session] != nil {
		s.voice.mu.Unlock()
		httpError(w, http.StatusConflict, i18n.S("这个会话已连接到另一通电话", "This conversation already has an active voice call"))
		return
	}
	if s.voice.bySession == nil {
		s.voice.bySession = make(map[string]*voiceListener)
	}
	s.voice.bySession[session] = listener
	s.voice.mu.Unlock()
	sub := s.Hub.SubscribeLive(session)
	defer s.Hub.Unsubscribe(sub)
	defer func() {
		s.voice.mu.Lock()
		defer s.voice.mu.Unlock()
		delete(s.voice.bySession, session)
		close(listener.done)
	}()

	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-cache")
	control := http.NewResponseController(w)
	if err := control.Flush(); err != nil {
		return
	}
	heartbeat := time.NewTicker(15 * time.Second)
	defer heartbeat.Stop()
	write := func(frame string) error {
		_ = control.SetWriteDeadline(time.Now().Add(3 * time.Second))
		defer control.SetWriteDeadline(time.Time{})
		if _, err := fmt.Fprint(w, frame); err != nil {
			return err
		}
		return control.Flush()
	}
	send := func(reply voiceReply) error {
		b, _ := json.Marshal(reply)
		return write("data: " + string(b) + "\n\n")
	}
	var observations voiceObservations
	for {
		select {
		case delivery := <-listener.replies:
			err := send(delivery.voiceReply)
			delivery.written <- err
			if err != nil {
				return
			}
		case message, ok := <-sub.C():
			if !ok {
				return
			}
			if message.ID != session || message.Reset {
				continue
			}
			if err := observations.receive(message, send); err != nil {
				return
			}
		case <-heartbeat.C:
			if auth.FromRemote(r) && s.Remote != nil {
				if device := s.Remote.Auth.Authenticate(r); device == nil || s.reauthNeeded(device) {
					return
				}
			}
			if write(": ping\n\n") != nil {
				return
			}
		case <-r.Context().Done():
			return
		}
	}
}

func (s *Server) sendVoiceReply(r *http.Request, sess *hub.Session) (any, error) {
	var reply voiceReply
	if err := json.NewDecoder(io.LimitReader(r.Body, 16<<10)).Decode(&reply); err != nil {
		return nil, err
	}
	reply.Text = strings.TrimSpace(reply.Text)
	reply.Kind = "" // Tool callers can speak explicitly; only the session observer emits lifecycle updates.
	if len(reply.Text) == 0 || len(reply.Text) > 3000 {
		return nil, fmt.Errorf("%s", i18n.S("请提供一条简短的播报", "Provide a short voice update"))
	}

	s.voice.mu.Lock()
	listener := s.voice.bySession[sess.ID()]
	s.voice.mu.Unlock()
	unavailable := fmt.Errorf("%s", i18n.S("这个会话当前没有可接收播报的通话", "This conversation has no active voice call to receive an update"))
	if listener == nil {
		return nil, unavailable
	}
	delivery := voiceDelivery{voiceReply: reply, written: make(chan error, 1)}
	timer := time.NewTimer(3 * time.Second)
	defer timer.Stop()
	select {
	case listener.replies <- delivery:
	case <-listener.done:
		return nil, unavailable
	case <-timer.C:
		return nil, unavailable
	case <-r.Context().Done():
		return nil, r.Context().Err()
	}
	select {
	case err := <-delivery.written:
		return nil, err
	case <-timer.C:
		return nil, fmt.Errorf("%s", i18n.S("未能确认播报已发给通话", "Could not confirm delivery to the voice call"))
	case <-r.Context().Done():
		return nil, r.Context().Err()
	}
}
