package auth

import "errors"

// Push: how the computer reaches this device's iPhone App while it isn't running (server/apppush.go). Kept on the
// device, like its App key, so revoking the device ends its notifications with it.
type Push struct {
	// Token: Apple's address of this App on this phone, hex. Whoever has it can only make the phone ring, and only
	// through a server holding the App's push key.
	Token string `json:"token,omitempty"`
	// Key: 32 bytes the phone made for this computer. Notices are sealed with it (AES-256-GCM), so the servers they
	// pass through can't read them; on the phone only the App and its notification extension have it.
	Key  []byte `json:"key,omitempty"`
	Lang string `json:"lang,omitempty"` // zh | en: the phone's language, for what it shows when it can't open a notice
}

// PushKeyLen is the length of Push.Key.
const PushKeyLen = 32

var ErrPushInvalid = errors.New("bad push registration")

func (p *Push) valid() bool {
	if len(p.Key) != PushKeyLen || len(p.Token) < 32 || len(p.Token) > 200 || (p.Lang != "zh" && p.Lang != "en") {
		return false
	}
	for _, c := range p.Token {
		if (c < '0' || c > '9') && (c < 'a' || c > 'f') {
			return false
		}
	}
	return true
}

// SetPush registers a device for notifications, replacing what it had; nil ends them. False: no such device.
//
// A phone's token names the App on it, not a pairing. Paired again, the phone is a new device with the same token,
// and the old entry, which stays until it expires, would make every notice arrive twice: the newest one takes it over.
func (s *Store) SetPush(id string, p *Push) (bool, error) {
	if p != nil && !p.valid() {
		return false, ErrPushInvalid
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	var mine *Device
	for _, d := range s.devs {
		if d.ID == id {
			mine = d
		}
	}
	if mine == nil {
		return false, nil
	}
	if p != nil {
		c := *p
		c.Key = append([]byte(nil), p.Key...)
		p = &c
		for _, d := range s.devs {
			if d != mine && d.Push != nil && d.Push.Token == p.Token {
				d.Push = nil
			}
		}
	}
	mine.Push = p
	s.flushLocked()
	return true, nil
}

// DropPush forgets a registration Apple no longer takes (the App was deleted), unless the phone has registered again
// since.
func (s *Store) DropPush(id, token string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, d := range s.devs {
		if d.ID == id && d.Push != nil && d.Push.Token == token {
			d.Push = nil
			s.flushLocked()
		}
	}
}

// PushDevices are the devices to send notices to, with their keys (Devices leaves those out).
func (s *Store) PushDevices() []Device {
	s.mu.Lock()
	defer s.mu.Unlock()
	now := s.now()
	var out []Device
	for _, d := range s.devs {
		if d.Push != nil && !d.Expired(now) {
			c, p := *d, *d.Push
			c.Push = &p
			out = append(out, c)
		}
	}
	return out
}
