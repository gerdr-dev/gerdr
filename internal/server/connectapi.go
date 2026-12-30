package server

import (
	"context"
	"net/http"
	"time"

	"github.com/gerdr-dev/gerdr/internal/peer"
	"github.com/gerdr-dev/gerdr/internal/remote"
)

// Gerdr Connect (internal/remote/connect.go, docs/dev/CONNECT.md): sign in with Google, pair with the account's
// other computers by a code, reach them by hole punching. All of /api/connect is local only (localOnlyPath): a
// remote device signing this computer in or out, or minting its pairing code, would be the person's call taken
// from them.
func (s *Server) connectRoutes(mux *http.ServeMux) {
	if s.Peers != nil {
		s.Peers.ConnectDial = s.Remote.CloudDial
	}
	mux.HandleFunc("GET /api/connect", func(w http.ResponseWriter, r *http.Request) {
		st := s.Remote.CloudStatus()
		// Paired: which of the account's devices this computer already drives (a host with a connect: address).
		paired := map[string]string{}
		if s.Peers != nil {
			for _, h := range s.Peers.Hosts() {
				if d := peer.ConnectDevice(h); d != "" {
					paired[d] = h.ID
				}
			}
		}
		writeJSON(w, map[string]any{"status": st, "paired": paired})
	})
	mux.HandleFunc("POST /api/connect/login", func(w http.ResponseWriter, r *http.Request) {
		var b struct {
			Server string `json:"server"`
		}
		_ = decode(r, &b)
		u, err := s.Remote.CloudLogin(b.Server)
		if err != nil {
			httpError(w, 400, err.Error())
			return
		}
		writeJSON(w, map[string]any{"url": u})
	})
	mux.HandleFunc("POST /api/connect/logout", func(w http.ResponseWriter, r *http.Request) {
		var b struct {
			Remove bool `json:"remove"`
		}
		_ = decode(r, &b)
		if err := s.Remote.CloudLogout(b.Remove); err != nil {
			httpError(w, 400, err.Error())
			return
		}
		writeJSON(w, map[string]any{"ok": true})
	})
	mux.HandleFunc("DELETE /api/connect/devices/{id}", func(w http.ResponseWriter, r *http.Request) {
		if err := s.Remote.CloudRemoveDevice(r.PathValue("id")); err != nil {
			httpError(w, 400, err.Error())
			return
		}
		writeJSON(w, map[string]any{"ok": true})
	})
	mux.HandleFunc("POST /api/connect/code", func(w http.ResponseWriter, r *http.Request) {
		code, exp, err := s.Remote.CloudPairCode(r.URL.Query().Get("legacy") == "1")
		if err != nil {
			httpError(w, 400, err.Error())
			return
		}
		writeJSON(w, map[string]any{"code": code, "expires": exp})
	})
	mux.HandleFunc("DELETE /api/connect/code", func(w http.ResponseWriter, r *http.Request) {
		s.Remote.CloudDropCode()
		writeJSON(w, map[string]any{"ok": true})
	})
	// A relay of the person's own (remote/connectrelay.go). PUT tries it first and keeps it only when it works.
	mux.HandleFunc("PUT /api/connect/relay", func(w http.ResponseWriter, r *http.Request) {
		var b struct {
			remote.CloudRelay
			Force bool `json:"force"`
		}
		if err := decode(r, &b); err != nil {
			httpError(w, 400, err.Error())
			return
		}
		res, err := s.Remote.SetCloudRelay(r.Context(), b.CloudRelay, b.Force)
		if err != nil {
			httpError(w, 400, err.Error())
			return
		}
		writeJSON(w, map[string]any{"test": res})
	})
	mux.HandleFunc("POST /api/connect/relay/test", func(w http.ResponseWriter, r *http.Request) {
		res, err := s.Remote.TestCloudRelay(r.Context())
		if err != nil {
			httpError(w, 400, err.Error())
			return
		}
		writeJSON(w, map[string]any{"test": res})
	})
	mux.HandleFunc("DELETE /api/connect/relay", func(w http.ResponseWriter, r *http.Request) {
		// ?forget=<kind> deletes what was entered; without it, only back to the public relay
		drop := s.Remote.DropCloudRelay
		if kind := r.URL.Query().Get("forget"); kind != "" {
			drop = func() error { return s.Remote.ForgetCloudRelay(kind) }
		}
		if err := drop(); err != nil {
			httpError(w, 400, err.Error())
			return
		}
		writeJSON(w, map[string]any{"ok": true})
	})
	// Pair with a computer of the account: the PAKE with the code read off its screen, then the ordinary peer
	// pairing with the invite it sends back (peer.Manager.Add), reached through Connect.
	mux.HandleFunc("POST /api/connect/pair", func(w http.ResponseWriter, r *http.Request) {
		if s.Peers == nil {
			httpError(w, 501, "no hosts here")
			return
		}
		var b struct {
			Device string `json:"device"`
			Code   string `json:"code"`
			Name   string `json:"name"`
		}
		if err := decode(r, &b); err != nil {
			httpError(w, 400, err.Error())
			return
		}
		ctx, cancel := context.WithTimeout(r.Context(), 60*time.Second)
		defer cancel()
		inv, err := s.Remote.CloudPair(ctx, b.Device, b.Code)
		if err != nil {
			httpError(w, 400, err.Error())
			return
		}
		if b.Name == "" {
			for _, d := range s.Remote.CloudStatus().Devices {
				if d.ID == b.Device {
					b.Name = d.Name
				}
			}
		}
		info, err := s.Peers.Add(ctx, inv, "", b.Name)
		if err != nil {
			httpError(w, 400, err.Error())
			return
		}
		writeJSON(w, info)
	})
}
