// Package connectpair is Gerdr Connect's pairing exchange (docs/dev/CONNECT.md "Pairing: a PAKE through the
// mailbox"), shared by the computer (internal/remote) and the phone Apps' library (mobile/gconnect), so both ends run
// exactly the same bytes.
//
// The 8-digit code the person reads off the computer is the password of a CPace exchange through the control
// plane's mailbox; the computer answers with its message and a box sealed with the resulting key, holding what the
// other side needs to pair (a console's peer invite, or a phone's pairing link). Neither the control plane nor the
// connector sees the code or anything to guess it from offline; a wrong code shows as a box that doesn't open.
package connectpair

import (
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/hkdf"
	"crypto/rand"
	"crypto/sha256"
	"errors"
	"strings"

	"filippo.io/cpace"
	"github.com/zbysir/dialhome/connect"

	"github.com/gerdr-dev/gerdr/internal/i18n"
)

// CodeLen is how many digits a pairing code has. LegacyCodeLen is what versions up to 2026-12 show and accept: codes
// of that length are still taken, and a computer can show one on request (docs/dev/CONNECT.md "Six digits, for now"
// says when to drop it).
const (
	CodeLen       = 8
	LegacyCodeLen = 6
)

const (
	// Kind is the mailbox request kind of the exchange.
	Kind = "gerdr-pair"
	// ad binds the exchange (and the box key) to this protocol and version.
	ad = "gerdr-connect-pair/1"
)

// Req is what the side typing the code sends.
type Req struct {
	A    []byte `json:"a"`
	Name string `json:"name"`
}

// Resp is the computer's answer.
type Resp struct {
	B   []byte `json:"b"`
	Box []byte `json:"box"`
}

// ErrWrongCode: the box didn't open, so the code typed wasn't the one shown (or it had expired).
var ErrWrongCode = errors.New(i18n.S("配对码不对。每个码只能试一次，请在那台电脑上重新出一个", "Wrong pairing code. Each code can be tried once: get a new one on that computer"))

// Normalize keeps only the digits ("123 456" → "123456").
func Normalize(c string) string {
	return strings.Map(func(r rune) rune {
		if r >= '0' && r <= '9' {
			return r
		}
		return -1
	}, c)
}

// Pair is the side typing the code: run the exchange with device (the computer) and return what its box held.
// self is this device's id, name what the computer is told this device is called.
func Pair(ctx context.Context, c *connect.Client, self, device, code, name string) ([]byte, error) {
	code = Normalize(code)
	if len(code) != CodeLen && len(code) != LegacyCodeLen {
		return nil, errors.New(i18n.S("配对码是 8 位数字（旧版 Gerdr 上是 6 位）", "The pairing code is 8 digits (6 on an older Gerdr)"))
	}
	a, st, err := cpace.Start(code, cpace.NewContextInfo(self, device, []byte(ad)))
	if err != nil {
		return nil, err
	}
	var resp Resp
	if err := c.Request(ctx, device, Kind, Req{A: a, Name: name}, &resp); err != nil {
		return nil, err
	}
	key, err := st.Finish(resp.B)
	if err != nil {
		return nil, err
	}
	plain, err := open(key, resp.Box)
	if err != nil {
		return nil, ErrWrongCode
	}
	return plain, nil
}

// Answer is the computer's side: code is the one it shows, from the device asking, self this computer's id; plain
// is what the box carries. Each call is a guess the caller must count: this side can't tell a right code from a
// wrong one, only the asking side can open the box.
func Answer(code, from, self string, req Req, plain []byte) (Resp, error) {
	b, key, err := cpace.Exchange(code, cpace.NewContextInfo(from, self, []byte(ad)), req.A)
	if err != nil {
		return Resp{}, err
	}
	box, err := seal(key, plain)
	if err != nil {
		return Resp{}, err
	}
	return Resp{B: b, Box: box}, nil
}

func aead(key []byte) (cipher.AEAD, error) {
	k, err := hkdf.Key(sha256.New, key, nil, ad+" box", 32)
	if err != nil {
		return nil, err
	}
	blk, err := aes.NewCipher(k)
	if err != nil {
		return nil, err
	}
	return cipher.NewGCM(blk)
}

func seal(key, plain []byte) ([]byte, error) {
	a, err := aead(key)
	if err != nil {
		return nil, err
	}
	nonce := make([]byte, a.NonceSize())
	if _, err := rand.Read(nonce); err != nil {
		return nil, err
	}
	return a.Seal(nonce, nonce, plain, nil), nil
}

func open(key, box []byte) ([]byte, error) {
	a, err := aead(key)
	if err != nil {
		return nil, err
	}
	if len(box) < a.NonceSize() {
		return nil, errors.New("short box")
	}
	return a.Open(nil, box[:a.NonceSize()], box[a.NonceSize():], nil)
}
