package auth

import (
	"bytes"
	"encoding/json"
	"strings"
	"testing"
	"time"
)

func TestPush(t *testing.T) {
	dir := t.TempDir()
	now := time.Now()
	open := func() *Store {
		s, err := New(Config{Dir: dir, TTL: 24 * time.Hour})
		if err != nil {
			t.Fatal(err)
		}
		s.now = func() time.Time { return now }
		return s
	}
	s := open()
	a, _ := s.NewDevice("iPhone GerdrApp/1", "1.2.3.4", "")
	b, _ := s.NewDevice("iPhone GerdrApp/1", "1.2.3.4", "")
	key := bytes.Repeat([]byte{7}, PushKeyLen)
	token := strings.Repeat("a1", 32)
	reg := &Push{Token: token, Key: key, Lang: "zh"}

	for name, p := range map[string]*Push{
		"short key":       {Token: token, Key: key[:16], Lang: "zh"},
		"no token":        {Key: key, Lang: "zh"},
		"a path in there": {Token: "../../" + token, Key: key, Lang: "zh"},
		"another script":  {Token: token, Key: key, Lang: "<b>"},
	} {
		if _, err := s.SetPush(a.ID, p); err != ErrPushInvalid {
			t.Errorf("%s: %v", name, err)
		}
	}
	if ok, err := s.SetPush("nobody", reg); ok || err != nil {
		t.Errorf("a device that isn't there: %v %v", ok, err)
	}
	if ok, err := s.SetPush(a.ID, reg); !ok || err != nil {
		t.Fatalf("%v %v", ok, err)
	}

	// Survives a restart, and what pages get has neither the token nor the key
	s = open()
	if l := s.PushDevices(); len(l) != 1 || l[0].ID != a.ID || l[0].Push.Token != token || !bytes.Equal(l[0].Push.Key, key) {
		t.Fatalf("after a restart: %+v", l)
	}
	j, _ := json.Marshal(s.Devices())
	if strings.Contains(string(j), token) || strings.Contains(string(j), `"key"`) || !strings.Contains(string(j), `"push":{"lang":"zh"}`) {
		t.Fatalf("the device list says too much: %s", j)
	}

	// The same phone paired again: the new device takes the notices over, or each would arrive twice
	if _, err := s.SetPush(b.ID, reg); err != nil {
		t.Fatal(err)
	}
	if l := s.PushDevices(); len(l) != 1 || l[0].ID != b.ID {
		t.Fatalf("paired again: %+v", l)
	}

	// Apple gave up on a token the phone has replaced since: the new one stays
	newer := strings.Repeat("b2", 32)
	_, _ = s.SetPush(b.ID, &Push{Token: newer, Key: key, Lang: "en"})
	s.DropPush(b.ID, token)
	if l := s.PushDevices(); len(l) != 1 || l[0].Push.Token != newer {
		t.Fatalf("dropped the wrong one: %+v", l)
	}
	s.DropPush(b.ID, newer)
	if l := s.PushDevices(); len(l) != 0 {
		t.Fatalf("still there: %+v", l)
	}

	// Off, revoked, expired: no more notices
	_, _ = s.SetPush(a.ID, reg)
	_, _ = s.SetPush(a.ID, nil)
	if len(s.PushDevices()) != 0 {
		t.Error("off, but still registered")
	}
	_, _ = s.SetPush(a.ID, reg)
	now = now.Add(48 * time.Hour)
	if len(s.PushDevices()) != 0 {
		t.Error("an expired device still gets notices")
	}
	now = now.Add(-48 * time.Hour)
	s.Revoke(a.ID)
	if len(s.PushDevices()) != 0 {
		t.Error("a revoked device still gets notices")
	}
}
