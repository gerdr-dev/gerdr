// Package auth 管「从远程（云端中继）进来的人是谁」：一次性配对码 + 每台设备一份长期凭据 + passkey。
//
// 照搬 herdr-web 的 internal/auth（设计理由在它的 docs/dev/SECURITY.md），gerdr 这边的差别只有一条：
// **本机口不走这里**。本机口（127.0.0.1:7870）照旧认 ~/.gerdr/token —— mac App、`gerdr session`、
// agent 自己都靠它；远程那条路**一律不认这个令牌**，见 docs/dev/REMOTE.md「两条路两套凭据」。
//
// 设计目标只有一句：**一台设备配一次，之后再也不用管**。所以：
//
//   - 长期凭据绑**设备**（cookie 里的随机令牌），不绑 IP。IP 会被复用、也会自己变（换 Wi-Fi、
//     蜂窝），绑了就是「既不安全又要反复配对」两头都输。同理不绑 UA —— 系统一升级就得重配。
//   - 落盘只存 sha256。这台机器上跑的 agent 天天读不可信内容，凭据文件被 prompt
//     injection 读走是日常风险，不是理论风险。
//   - 配对码只在内存里、5 分钟过期、用一次就废。所以磁盘上不存在任何能直接远程登录的明文。
package auth

import (
	"crypto/hmac"
	"crypto/pbkdf2"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/gerdr-dev/gerdr/internal/i18n"
)

// CookieName 前端读不到（HttpOnly），只有服务端用。和本机口那个按令牌算的 cookie 名字不一样：
// 两个 origin 本来就不共享 cookie，名字分开只是让人在开发者工具里一眼分得清。
const CookieName = "gerdr_dev"

// CodeTTL：配对码的有效期。短到「拍走截图也没用」，长到够你走回沙发上扫码。
const CodeTTL = 5 * time.Minute

// 配对码的字母表去掉了 0/1/I/L/O —— 这个码是要在终端里念给自己、在手机上手输的。
const codeAlphabet = "23456789ABCDEFGHJKMNPQRSTUVWXYZ"

const codeLen = 8

// flushEvery：LastSeen 变化不值得每个请求写一次盘（界面上的请求很密）。
const flushEvery = 30 * time.Second

type Device struct {
	ID    string `json:"id"`
	Label string `json:"label"`
	// Note: the person's own name for the device ("my Pixel", "work iPad"), set in Settings or with gerdr remote
	// note. Label is what the device said it is at pairing, which is often the same for every phone.
	Note     string    `json:"note,omitempty"`
	Hash     string    `json:"hash"` // sha256(令牌明文)，明文只在签发那一刻存在
	Created  time.Time `json:"created"`
	LastSeen time.Time `json:"lastSeen"`
	LastIP   string    `json:"lastIp"`
	Expires  time.Time `json:"expires"` // 零值 = 永不过期
	// PasskeyAt 是上一次**真的过了一把 passkey** 的时刻。
	//
	// Written by a passkey assertion, a local approval (GrantStepUp) and, since 2026-11-16, a pairing code
	// (Redeem): a code is minted by the person at the computer, so a device that just used one may add a passkey
	// right away instead of asking that computer a second time (user decision). The device is still temporary
	// (Temp) until it binds a passkey or an App key; the cost is that a photographed code used within minutes
	// can bind one and stay. Kept apart from VerifiedAt because the App key renews VerifiedAt without a passkey.
	PasskeyAt time.Time `json:"passkeyAt"`
	// VerifiedAt 是上一次「人证明了自己在场」的时刻：配对成功，或者过了一次 passkey。
	// 注册过 passkey 之后，服务端会要求这个时间足够新，否则要求重新验一次 ——
	// 这是把「cookie 被偷」的可用窗口从整个 TTL 压到一天的那个机制。
	VerifiedAt time.Time `json:"verifiedAt"`
	// Temp：配对码进来的临时设备（Config.PairTTL）。Expires 定死在配对那一刻 + PairTTL，用了也**不续期**；
	// 在这台设备上过一次 passkey（MarkVerified）就转正，按 TTL 滑动。配对码只是「让新设备进门」，
	// 要长期留下就得绑一把 passkey —— 码被拍走 / 设备丢了，最多半小时的口子。
	Temp bool `json:"temp,omitempty"`
	// Fixed: a lent device (MintCodeFor): temporary until Expires whatever it binds, so a passkey or Face ID added on
	// it doesn't keep it.
	Fixed bool `json:"fixed,omitempty"`
	// Peer: another Gerdr (a console, docs/dev/MULTIHOST.md) that drives this computer, paired with a peer code.
	// Never temporary and never asked for a passkey again (ReauthNeeded): a machine can't touch Face ID, and a
	// link that drops every day is useless. Only a peer code minted here by a person makes one.
	Peer bool `json:"peer,omitempty"`
	// AppKey: the phone App's hardware-bound key for re-verifying with Face ID (appkey.go). Gone with the device.
	AppKey *AppKey `json:"appKey,omitempty"`
	// Push: the iPhone App's registration for notifications (push.go). Gone with the device.
	Push *Push `json:"push,omitempty"`
}

func (d Device) Expired(now time.Time) bool {
	return !d.Expires.IsZero() && now.After(d.Expires)
}

type Config struct {
	Dir string
	// TTL 是滑动过期（每次用都续期）。0 = 永不过期。
	TTL time.Duration
	// PairTTL：配对码换来的设备只活这么久（不续期，见 Device.Temp）。0 = 和别的设备一样按 TTL。
	PairTTL time.Duration
}

type Store struct {
	cfg Config

	mu       sync.Mutex
	devs     []*Device
	codes    map[string]pairCode // 配对码 → 过期时刻 / 是不是给另一台 Gerdr 的
	cli      []*CLIRequest       // 等批准的 App 登录（cliapprove.go）
	appChal  []appChallenge      // outstanding App key challenges (appkey.go)
	handoffs []handoff           // one-time links into another browser (handoff.go)
	dirty    bool
	flushed  time.Time
	guard    tamperGuard

	now func() time.Time // 测试用
}

func New(cfg Config) (*Store, error) {
	s := &Store{cfg: cfg, codes: map[string]pairCode{}, now: time.Now}
	if err := s.load(); err != nil {
		return nil, err
	}
	return s, nil
}

/* ------------------------------------------------------------------ 落盘 */

func (s *Store) file() string { return filepath.Join(s.cfg.Dir, "devices.json") }

func (s *Store) load() error {
	b, err := os.ReadFile(s.file())
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return nil
		}
		return err
	}
	var w struct{ Devices []*Device }
	if err := json.Unmarshal(b, &w); err != nil {
		return err
	}
	now := s.now()
	for _, d := range w.Devices {
		if !d.Expired(now) {
			s.devs = append(s.devs, d)
		}
	}
	s.guard.note(s.file())
	return nil
}

func (s *Store) flushLocked() {
	s.dirty = false
	s.flushed = s.now()
	if err := os.MkdirAll(s.cfg.Dir, 0o700); err != nil {
		return
	}
	b, err := json.MarshalIndent(struct{ Devices []*Device }{s.devs}, "", "  ")
	if err != nil {
		return
	}
	// 先写临时文件再 rename：崩在中间也不会留下一个解不开的 devices.json
	// （解不开就等于所有设备一起掉线）
	tmp := s.file() + ".tmp"
	if os.WriteFile(tmp, b, 0o600) == nil {
		_ = os.Rename(tmp, s.file())
	}
	s.guard.note(s.file())
}

// Flush 把攒着的 LastSeen 落盘。
func (s *Store) Flush() {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.dirty {
		s.flushLocked()
	}
}

/* ------------------------------------------------------------------ 配对码 */

// MintCode 出一个一次性配对码。旧的不作废 —— 连着出两次时，先扫哪个都能用。
//
// **只能从本机口调**（server 那边把关）：配对码造出来的是一份独立的、不随创造者一起被撤销的凭据，
// 远程设备能出码的话，手机被人拿去一次就能留下一台你踢不掉的设备（herdr-web SECURITY.md §11）。
func (s *Store) MintCode() (string, time.Time) { return s.mint(false, "") }

// MintCodeFor is MintCode for a device that is only lent (Settings → Add a device → valid for 1 day / 30 minutes):
// the device it pairs lapses after ttl, not renewed, and stays temporary even if it binds a passkey or Face ID
// (Device.Fixed), so handing a phone to someone for an afternoon doesn't leave it signed in. ttl 0 = MintCode.
func (s *Store) MintCodeFor(ttl time.Duration) (string, time.Time) {
	code, exp := s.mint(false, "")
	if ttl > 0 {
		s.mu.Lock()
		if pc, ok := s.codes[code]; ok {
			pc.ttl = ttl
			s.codes[code] = pc
		}
		s.mu.Unlock()
	}
	return code, exp
}

// DropCode voids a code before it is used: its dialog minted another one (another validity) or was closed. A peer
// code with it, so discovery stops answering once no typeable code is left (HasLivePeerCode).
func (s *Store) DropCode(code string) {
	code = normalizeCode(code)
	s.mu.Lock()
	defer s.mu.Unlock()
	delete(s.codes, code)
}

// MintPeerCode: a code for another Gerdr to pair as a console (docs/dev/MULTIHOST.md). Same rule as MintCode: local
// port only. It only redeems through RedeemPeer and a normal code never does, so the pair page (a browser) can't end
// up holding a peer device, and a console can't be paired with a phone's code.
func (s *Store) MintPeerCode() (string, time.Time) { return s.mint(true, "") }

// MintPeerCodeFor is MintPeerCode for a code that may also be typed by hand into a console that found this computer
// on the local network (remote/discover.go): the console then proves it knows the code without sending it, bound to
// the certificate it is talking to (fp), so a look-alike on the network learns nothing it could replay. fp: the peer
// port certificate's fingerprint.
func (s *Store) MintPeerCodeFor(fp string) (string, time.Time) { return s.mint(true, fp) }

type pairCode struct {
	exp  time.Time
	peer bool
	ttl  time.Duration // MintCodeFor: the paired device lapses after this, fixed (0 = Config.PairTTL)
	key  []byte        // PeerProofKey(code, fp), for RedeemPeerProof; nil = the code is only redeemed as is
}

func (s *Store) mint(peer bool, fp string) (string, time.Time) {
	code := randCode()
	exp := s.now().Add(CodeTTL)
	var key []byte
	if fp != "" {
		key = PeerProofKey(code, fp) // slow on purpose: outside the lock
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	for c, e := range s.codes {
		if s.now().After(e.exp) {
			delete(s.codes, c)
		}
	}
	s.codes[code] = pairCode{exp: exp, peer: peer, key: key}
	return code, exp
}

// PeerProofKey: what a typed peer code becomes, bound to the certificate it is used against. PBKDF2 with many rounds:
// the code has 40 bits, and whoever sees a proof (a look-alike host the console was fooled into) must not be able to
// try every code against it offline within the code's 5 minutes.
func PeerProofKey(code, fp string) []byte {
	k, _ := pbkdf2.Key(sha256.New, normalizeCode(code), []byte("gerdr-peer-proof:"+fp), 300_000, 32)
	return k
}

// PeerProof: HMAC(key, nonce), what the console sends instead of the code.
func PeerProof(key []byte, nonce string) string {
	h := hmac.New(sha256.New, key)
	h.Write([]byte(nonce))
	return hex.EncodeToString(h.Sum(nil))
}

// HasLivePeerCode: a peer code that can be typed by hand is live (discovery answers only then).
func (s *Store) HasLivePeerCode() bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	now := s.now()
	for _, pc := range s.codes {
		if pc.peer && pc.key != nil && now.Before(pc.exp) {
			return true
		}
	}
	return false
}

// RedeemPeerProof: RedeemPeer for a console that typed the code (MintPeerCodeFor). nonce is the console's, at least
// 16 characters, so a proof seen once can't be sent again.
func (s *Store) RedeemPeerProof(nonce, proof, name, ip string) (*Device, string, error) {
	if len(nonce) < 16 || len(nonce) > 128 {
		return nil, "", ErrBadCode
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	now := s.now()
	hit := ""
	for c, pc := range s.codes {
		if pc.peer && pc.key != nil && now.Before(pc.exp) && hmac.Equal([]byte(PeerProof(pc.key, nonce)), []byte(proof)) {
			hit = c
		}
	}
	if hit == "" {
		return nil, "", ErrBadCode
	}
	delete(s.codes, hit)
	return s.newPeerLocked(name, ip)
}

var ErrBadCode = errors.New(i18n.S("配对码不对或者已经过期了", "wrong or expired pairing code"))

// Redeem 用配对码换一台设备的长期凭据。返回的令牌明文只在这一次出现，之后只有哈希。
func (s *Store) Redeem(code, ua, ip string) (*Device, string, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	pc, ok := s.takeCodeLocked(code, false)
	if !ok {
		return nil, "", ErrBadCode
	}
	d, token := s.newLocked(ua, ip, "")
	d.PasskeyAt = d.VerifiedAt // the code is the person at the computer: adding a passkey next needs no approval
	switch {
	case pc.ttl > 0: // lent: lapses at the chosen time whatever it binds
		d.Temp, d.Fixed, d.Expires = true, true, s.now().Add(pc.ttl)
		s.flushLocked()
	case s.cfg.PairTTL > 0:
		d.Temp, d.Expires = true, s.now().Add(s.cfg.PairTTL)
		s.flushLocked()
	}
	return d, token, nil
}

// RedeemPeer: a peer code for a console's device. name is the console's own name, shown in the device list.
func (s *Store) RedeemPeer(code, name, ip string) (*Device, string, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if _, ok := s.takeCodeLocked(code, true); !ok {
		return nil, "", ErrBadCode
	}
	return s.newPeerLocked(name, ip)
}

func (s *Store) newPeerLocked(name, ip string) (*Device, string, error) {
	d, token := s.newLocked("", ip, "")
	name = strings.TrimSpace(name)
	if r := []rune(name); len(r) > 64 {
		name = string(r[:64])
	}
	d.Label, d.Peer = "Gerdr · "+name, true
	s.flushLocked()
	return d, token, nil
}

// takeCodeLocked: is code a live code of this kind; used up if so.
func (s *Store) takeCodeLocked(code string, peer bool) (pairCode, bool) {
	code = normalizeCode(code)
	if code == "" {
		return pairCode{}, false
	}
	// 遍历比对而不是直接查 map：码只有 40 位，别把「猜对了几位」这种信息泄在时间里
	var hit string
	now := s.now()
	for c, pc := range s.codes {
		if subtle.ConstantTimeCompare([]byte(c), []byte(code)) == 1 && now.Before(pc.exp) && pc.peer == peer {
			hit = c
		}
	}
	if hit == "" {
		return pairCode{}, false
	}
	pc := s.codes[hit]
	delete(s.codes, hit) // 用一次就废
	return pc, true
}

// NewDevice 不走配对码直接签一台设备。只给 passkey 登录用（新设备过了 passkey 就直接换一份凭据，
// 不用回机器前拿码）。别拿它当别的认证路径。
func (s *Store) NewDevice(ua, ip, note string) (*Device, string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.newLocked(ua, ip, note)
}

func (s *Store) newLocked(ua, ip, note string) (*Device, string) {
	now := s.now()
	token := randToken()
	label := LabelFromUA(ua)
	if note != "" {
		label += "（" + note + "）"
	}
	d := &Device{ID: randID(), Label: label, Hash: hashToken(token), Created: now, LastSeen: now, LastIP: ip, VerifiedAt: now}
	if s.cfg.TTL > 0 {
		d.Expires = now.Add(s.cfg.TTL)
	}
	s.devs = append(s.devs, d)
	s.flushLocked()
	return d, token
}

/* ------------------------------------------------------------------ 设备 */

// Devices lists the paired devices. It is what pages get too, so a device's push registration comes without its token
// and key: that it has one is all they need (PushDevices has them).
func (s *Store) Devices() []Device {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := make([]Device, 0, len(s.devs))
	for _, d := range s.devs {
		c := *d
		if d.Push != nil {
			c.Push = &Push{Lang: d.Push.Lang}
		}
		out = append(out, c)
	}
	return out
}

// Revoke 支持 ID 前缀，命令行上不用抄全。
func (s *Store) Revoke(id string) (string, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for i, d := range s.devs {
		if d.ID == id || (len(id) >= 4 && strings.HasPrefix(d.ID, id)) {
			label := d.Label
			s.devs = append(s.devs[:i], s.devs[i+1:]...)
			s.flushLocked()
			return label, true
		}
	}
	return "", false
}

func (s *Store) RevokeAll() int {
	s.mu.Lock()
	defer s.mu.Unlock()
	n := len(s.devs)
	s.devs = nil
	s.flushLocked()
	return n
}

/* ------------------------------------------------------------------ 认证 */

// Ident 是「这个远程请求是哪台设备」。只有 cookie 一种来源，所以都是浏览器自动带的（要防 CSRF）。
type Ident struct {
	Label  string
	Device *Device
	// VerifiedAt / PasskeyAt 透出来给上层判断「要不要重新验一次」「能不能再加一把 passkey」。
	// 判断放在 server 那边做，因为「有没有注册过 passkey」是它才知道的事。
	VerifiedAt time.Time
	PasskeyAt  time.Time
	// Active: the device is in use right now (its previous request was under ReauthIdle ago; the server also
	// counts an open /ws). A due re-verification waits for a break while it is (ReauthNeeded).
	Active bool
}

// Authenticate 只认设备 cookie。**没有 Bearer、没有「本机免认证」**：这个函数只服务中继那条路，
// 那条路上的源地址是中继说的、令牌文件是 agent 读得到的，两样都不能当身份。
func (s *Store) Authenticate(r *http.Request) *Ident {
	c, err := r.Cookie(CookieName)
	if err != nil || c.Value == "" {
		return nil
	}
	d, prev := s.lookupSeen(c.Value, ClientIP(r))
	if d == nil {
		return nil
	}
	return &Ident{Label: d.Label, Device: d, VerifiedAt: d.VerifiedAt, PasskeyAt: d.PasskeyAt,
		Active: !prev.IsZero() && s.now().Sub(prev) < ReauthIdle}
}

// IdentByID is Authenticate's result for a device id (nil when the device is gone or expired). For places whose
// credential isn't on this origin: a port subdomain's session (internal/portproxy) only remembers which device it
// came from and checks here on every request, so revoking the device, or it falling due to verify again, ends
// the subdomains at once instead of when their own session runs out.
func (s *Store) IdentByID(id string) *Ident {
	s.mu.Lock()
	defer s.mu.Unlock()
	now := s.now()
	for _, d := range s.devs {
		if d.ID == id {
			if d.Expired(now) {
				return nil
			}
			c := *d
			return &Ident{Label: c.Label, Device: &c, VerifiedAt: c.VerifiedAt, PasskeyAt: c.PasskeyAt,
				Active: !c.LastSeen.IsZero() && now.Sub(c.LastSeen) < ReauthIdle}
		}
	}
	return nil
}

// Touch marks a device as just used: the remote UI's /ws closing (the page goes away or the phone sleeps), so a
// break is counted from then, not from its last HTTP request, which may be long before while it sat open.
func (s *Store) Touch(id string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, d := range s.devs {
		if d.ID == id {
			d.LastSeen = s.now()
			s.dirty = true
		}
	}
}

func (s *Store) lookup(token, ip string) *Device {
	d, _ := s.lookupSeen(token, ip)
	return d
}

// lookupSeen also returns when the device was seen before this request (zero for an unknown token).
func (s *Store) lookupSeen(token, ip string) (*Device, time.Time) {
	h := hashToken(token)
	s.mu.Lock()
	defer s.mu.Unlock()
	now := s.now()
	for _, d := range s.devs {
		if subtle.ConstantTimeCompare([]byte(d.Hash), []byte(h)) == 1 {
			if d.Expired(now) {
				return nil, time.Time{}
			}
			prev := d.LastSeen
			d.LastSeen = now
			if ip != "" {
				d.LastIP = ip
			}
			if s.cfg.TTL > 0 && !d.Temp {
				d.Expires = now.Add(s.cfg.TTL) // 滑动续期：天天用的设备永远不掉（配对码进来的临时设备不续，见 Device.Temp）
			}
			s.dirty = true
			if now.Sub(s.flushed) > flushEvery {
				s.flushLocked()
			}
			c := *d
			return &c, prev
		}
	}
	return nil, time.Time{}
}

// ClientIP 就是对端地址，**不看 X-Forwarded-For**：前面没有任何可信的反代，XFF 只可能是客户端
// 自己写的 —— 信了它，谁都能换一个「源 IP」把限速绕干净。中继那条路上的真实 IP 是隧道带过来、
// 填进 RemoteAddr 的（relay.srcConn）。
func ClientIP(r *http.Request) string {
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		return r.RemoteAddr
	}
	return host
}

// CheckTampered 看一眼凭据文件有没有被外部改过，被改过就调一次 alert。
func (s *Store) CheckTampered(alert func(string)) {
	s.guard.check(i18n.S("设备凭据文件", "the device credentials file"), alert)
}

// RequireReverify makes a device prove presence again on its next request (a passkey, an approval, or its App key's
// Face ID), without revoking it: for a device that looks wrong but shouldn't have to pair again. It only drops
// VerifiedAt; PasskeyAt, the credential and the App key stay. Has an effect only where re-verification applies at
// all (ReauthNeeded: a passkey registered or the device's own App key, not a peer). Returns the device's label.
func (s *Store) RequireReverify(id string) (string, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, d := range s.devs {
		if d.ID == id {
			d.VerifiedAt = time.Unix(1, 0) // not zero: zero means "before this existed" and falls back to Created
			s.flushLocked()
			return d.Label, true
		}
	}
	return "", false
}

// NoteMax caps a device note: it is a name, not a document.
const NoteMax = 100

// SetNote sets (or, empty, clears) a device's note. Returns the device's label.
func (s *Store) SetNote(id, note string) (string, bool) {
	note = strings.TrimSpace(note)
	if r := []rune(note); len(r) > NoteMax {
		note = string(r[:NoteMax])
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, d := range s.devs {
		if d.ID == id {
			d.Note = note
			s.flushLocked()
			return d.Label, true
		}
	}
	return "", false
}

// MarkVerified records a passkey assertion just made (login/finish and register/finish). PasskeyAt is otherwise
// written only by a local approval (GrantStepUp) and a pairing code (Redeem): never by a cookie alone, which is
// what StepUpNeeded relies on.
func (s *Store) MarkVerified(id string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, d := range s.devs {
		if d.ID == id {
			now := s.now()
			d.VerifiedAt = now
			d.PasskeyAt = now
			if d.Temp && !d.Fixed { // 过了 passkey：配对码进来的临时设备转正（借出去的不转）
				d.Temp, d.Expires = false, time.Time{}
				if s.cfg.TTL > 0 {
					d.Expires = now.Add(s.cfg.TTL)
				}
			}
			s.flushLocked()
			return
		}
	}
}

// GrantStepUp：本机批准了这台设备加 passkey（Approvals）。只写 PasskeyAt —— 它回答的是「能不能再加一把
// passkey」，本机那个人亲手点的批准和刚过了一把 passkey 同样算数；VerifiedAt 不动，重新验证的要求照旧。
// 调用点只有本机口上的 /api/remote/stepup/approve，远程那条路碰不到（remoteGuard 拦着）。
func (s *Store) GrantStepUp(id string) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, d := range s.devs {
		if d.ID == id {
			d.PasskeyAt = s.now()
			s.flushLocked()
			return true
		}
	}
	return false
}

/* ------------------------------------------------------------------ cookie */

// IssueCookie 永远带 Secure：远程那条路一定是 https（TLS 在本进程终止）。
func (s *Store) IssueCookie(w http.ResponseWriter, token string) {
	http.SetCookie(w, &http.Cookie{
		Name:  CookieName,
		Value: token,
		Path:  "/",
		// SameSite=Strict：外站发起的请求一律带不上这个 cookie。代价是从别的 app 点链接
		// 进来时首次导航不带 cookie —— 那一下拿到的是配对页，页面上的 whoami 会带着 cookie
		// 再问一次，认出来就直接刷新进去（见 pairpage.html）。
		SameSite: http.SameSiteStrictMode,
		HttpOnly: true,
		Secure:   true,
		MaxAge:   int(s.cookieMaxAge().Seconds()),
	})
}

// cookieMaxAge：浏览器把 cookie 上限压到 400 天，所以「永不过期」在浏览器那边只能是
// 400 天 + 每次打开页面重新下发（whoami 那里会刷）。
func (s *Store) cookieMaxAge() time.Duration {
	if s.cfg.TTL <= 0 || s.cfg.TTL > 400*24*time.Hour {
		return 400 * 24 * time.Hour
	}
	return s.cfg.TTL
}

func (s *Store) ClearCookie(w http.ResponseWriter) {
	http.SetCookie(w, &http.Cookie{
		Name: CookieName, Value: "", Path: "/",
		SameSite: http.SameSiteStrictMode, HttpOnly: true, Secure: true, MaxAge: -1,
	})
}

/* ------------------------------------------------------------------ 小工具 */

func hashToken(t string) string {
	sum := sha256.Sum256([]byte(t))
	return hex.EncodeToString(sum[:])
}

func randToken() string {
	b := make([]byte, 32)
	must(b)
	return base64.RawURLEncoding.EncodeToString(b)
}

func randID() string {
	b := make([]byte, 6)
	must(b)
	return hex.EncodeToString(b)
}

// randCode 用拒绝采样，别让字母表长度不整除 256 引入偏斜。
func randCode() string {
	out := make([]byte, 0, codeLen)
	buf := make([]byte, 1)
	max := byte(len(codeAlphabet) * (256 / len(codeAlphabet)))
	for len(out) < codeLen {
		must(buf)
		if buf[0] >= max {
			continue
		}
		out = append(out, codeAlphabet[int(buf[0])%len(codeAlphabet)])
	}
	return string(out)
}

func must(b []byte) {
	if _, err := rand.Read(b); err != nil {
		panic(i18n.S("crypto/rand 读不出来：", "can't read crypto/rand: ") + err.Error()) // 这台机器上没有随机数，别硬撑
	}
}

// normalizeCode 容忍手输的大小写、空格和连字符，别的一律当错。
//
// 不做 O→0 / I→1 这类「纠正」：字母表里 0 1 I L O 五个字符全都没有，所以看到它们只能
// 说明用户抄错了，猜哪个都是瞎猜。
func normalizeCode(in string) string {
	var b strings.Builder
	for _, r := range strings.ToUpper(in) {
		if r == ' ' || r == '-' || r == '_' {
			continue
		}
		if !strings.ContainsRune(codeAlphabet, r) {
			return ""
		}
		b.WriteRune(r)
	}
	if b.Len() != codeLen {
		return ""
	}
	return b.String()
}

// LabelFromUA 只求「在设备列表里能认出是哪台」，不求准。
func LabelFromUA(ua string) string {
	dev := i18n.S("未知设备", "Unknown device")
	switch {
	case strings.Contains(ua, "iPad"):
		dev = "iPad"
	case strings.Contains(ua, "iPhone"):
		dev = "iPhone"
	case strings.Contains(ua, "Android"):
		dev = "Android"
	case strings.Contains(ua, "Macintosh"), strings.Contains(ua, "Mac OS X"):
		dev = "Mac"
	case strings.Contains(ua, "Windows"):
		dev = "Windows"
	case strings.Contains(ua, "Linux"):
		dev = "Linux"
	}
	br := ""
	switch {
	case strings.Contains(ua, "GerdrApp/"): // 安卓 App 的 WebView（android/ 里给 UA 加的那一截），和手机浏览器分开
		br = "App"
	case strings.Contains(ua, "Edg"):
		br = "Edge"
	case strings.Contains(ua, "CriOS"), strings.Contains(ua, "Chrome"):
		br = "Chrome"
	case strings.Contains(ua, "Firefox"), strings.Contains(ua, "FxiOS"):
		br = "Firefox"
	case strings.Contains(ua, "Safari"):
		br = "Safari"
	}
	if br == "" {
		return dev
	}
	return dev + " · " + br
}
