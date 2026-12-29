package config

import (
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"github.com/gerdr-dev/gerdr/internal/edition"
	"github.com/gerdr-dev/gerdr/internal/i18n"
)

// Remote 是远程访问（云端中继）的配置。和别的服务配置不一样，它**也能写在文件里**
// （<数据目录>/remote/remote.json，`gerdr remote join` 写的）：mac App 从 Finder 起，拿不到 shell 里
// export 的环境变量，只认环境变量的话 App 里永远开不了远程。环境变量照样能给，**给了就盖过文件**。
//
// 文件里有 DNS 服务商的 token（签证书用），0600。它和证书私钥、中继身份私钥是同一档：这台机器上
// 跑的 agent 读得到 —— 能读你文件的东西早就有你的 shell 了，这里能做的是别再往 agent 的**环境**里
// 漏（GERDR_* 不往下传，见 sysenv.ChildEnv；acme 签完把脱了前缀的那份撤掉）。
type Remote struct {
	RelayURL string // GERDR_RELAY_URL：中继控制面，https://relay.example.com
	Host     string // GERDR_RELAY_HOST：在中继上注册的主机名，也是 passkey 的 RPID
	// 证书：二选一。ACME 走 DNS-01 自己签（推荐，见 internal/acme）；或者自己给两个文件。
	ACMEDNS     string // GERDR_ACME_DNS：cloudflare / alidns / …
	ACMEEmail   string // GERDR_ACME_EMAIL
	ACMEStaging bool   // GERDR_ACME_STAGING=1：用 Let's Encrypt 的测试环境（调试时一定要开，正式环境一周 5 张）
	TLSCert     string // GERDR_TLS_CERT
	TLSKey      string // GERDR_TLS_KEY
	// Tailscale: the certificate comes from the Tailscale client on this machine (`tailscale cert`), for its tailnet
	// name (Host is that name). The no-domain way in, with direct access. remote.json `tailscale`.
	Tailscale bool
	// TailscaleBin / TailscaleSocket: the tailscale CLI and tailscaled's socket, set by hand when finding them fails
	// (a tailscaled started with its own --socket). Empty = find them. Describe this machine, so Remove keeps them.
	TailscaleBin, TailscaleSocket string
	// DeviceTTL：设备凭据的滑动过期，GERDR_DEVICE_TTL_DAYS，默认 90，0 = 永不过期。
	DeviceTTL time.Duration
	// ReauthAfter：注册过 passkey 之后多久要再验一次，GERDR_REAUTH_HOURS，默认 24，0 = 不要求。
	ReauthAfter time.Duration
	// LanPort：局域网直连口（安卓 App 在家时不绕中继，直接连这儿），GERDR_LAN_PORT，默认 DefaultLanPort，0 = 不开。
	// 和远程口同一张证书、同一套规则，只服务本地网络里的对端。见 docs/dev/ANDROID.md「局域网直连」。
	LanPort int
	// LanTailnet: the LAN port also serves phones on this machine's tailnet (Tailscale), so they skip the relay
	// from anywhere. GERDR_LAN_TAILNET=0 or remote.json `"lanTailnet": false` turns it off; on by default, since
	// it opens nothing new to the internet (lan.ViaTailnet) and every request still needs a device credential.
	LanTailnet bool
	// LanIPv6: the LAN port also serves phones over IPv6 from anywhere, on this machine's global IPv6 addresses
	// (home broadband has no NAT there; the router may still drop inbound, then the App's probe fails and it stays
	// on the relay). GERDR_LAN_IPV6=0 or remote.json `"lanIPv6": false` turns it off. On by default: what it opens
	// is reachable through the relay already, with the same device credential, passkeys and Host whitelist.
	LanIPv6 bool
	// Direct: direct access instead of the relay. The LAN port is the way in and serves any peer, with the same
	// certificate and rules as the relay path; how phones reach it (Tailscale, frp, a router's port forward) is the
	// person's own network, Gerdr doesn't know or care. remote.json `direct`. docs/dev/REMOTE.md "Direct access".
	Direct bool
	// URLPort: the port in the address phones open, in direct access. 0 = the LAN port (Tailscale: phones reach
	// this Mac's port as is); 443 = none (frp / a port forward facing the internet on 443). remote.json `urlPort`.
	URLPort int
	// PairTTL: a device paired with a code lives only this long, not renewed, until it binds a passkey or an App key.
	// GERDR_PAIR_TTL_MINUTES / remote.json pairTTLMinutes. Default 0 = a paired device is a device like any other
	// (sliding DeviceTTL): passkeys and Face ID are optional, extra protection a person adds when they want it (user
	// decision 2026-12-04; it was 30 minutes, which forced one on every phone and browser). Set it to bring that back.
	PairTTL time.Duration
	// AndroidCerts：认哪些安卓 App 的签名证书（SHA-256 指纹，冒号分隔的十六进制）—— 它们能在 App 的 WebView 里
	// 用这个域名的 passkey（assetlinks.json + android:apk-key-hash origin）。官方那把（OfficialAndroidCert）总在；
	// 自己编的 debug 包要用 passkey 时加上 debug 钥匙的指纹：GERDR_ANDROID_CERTS（逗号分隔）或 remote.json 的 androidCerts。
	AndroidCerts []string
	// PeerPort: the port another Gerdr (a console, docs/dev/MULTIHOST.md) drives this computer on, with a
	// self-signed certificate the console pinned when pairing. Needs no remote access, no domain: only browsers need
	// those, and a console isn't one. GERDR_PEER_PORT or remote.json `peerPort`, default DefaultPeerPort, 0 = off.
	PeerPort int
	// PeerAddrs: extra host:port addresses for invites, put before the local network and tailnet ones it finds by
	// itself, for a console that reaches this computer some other way (frp, a port forward). GERDR_PEER_ADDRS,
	// comma separated.
	PeerAddrs []string
	// PeerRelay*: consoles also reach the peer port through a dialhome relay, for when they're on no shared network
	// (internal/remote/peerrelay.go). No domain, no certificate: the relay routes by the name in the TLS handshake,
	// which needs no DNS record, and the console pins the peer port's own certificate. URL: the relay's control plane
	// (https://relay.example.com); Host: the name registered there; Addr: where the relay takes TLS connections
	// (default <relay's host>:443). remote.json `peerRelayURL` / `peerRelayHost` / `peerRelayAddr`.
	PeerRelayURL, PeerRelayHost, PeerRelayAddr string
}

// DefaultConnectServer: the Gerdr Connect control plane (sign in with Google; devices of one account reach each
// other through NAT hole punching, docs/dev/CONNECT.md). GERDR_CONNECT_SERVER overrides it, e.g. for one's own.
const DefaultConnectServer = "https://connect.gerdr.dev"

// ConnectServer: where `gerdr connect login` signs in when not told otherwise.
func ConnectServer() string {
	if v := strings.TrimSpace(os.Getenv("GERDR_CONNECT_SERVER")); v != "" {
		return strings.TrimRight(v, "/")
	}
	return DefaultConnectServer
}

// DefaultPeerPort: next to the LAN port (7878); 7879 and up are often taken by debug instances.
func DefaultPeerPort() int { return edition.PeerPort() }

// DefaultLanPort：7870 是本机口、7871 是 make dev 的调试实例。
func DefaultLanPort() int { return edition.LANPort() }

// AndroidPackage / OfficialAndroidCert：官方安卓 App（android/）的包名和 release 签名证书指纹。
// **换签名钥匙要同步改这里**，不然新包在 App 里刷不了 passkey（只能退回浏览器批准那条）。
const (
	AndroidPackage      = "io.github.zbysir.gerdr"
	OfficialAndroidCert = "EF:F0:C5:DD:81:B7:22:57:79:53:00:18:26:DC:4D:58:CC:E3:5A:AD:F6:E1:6A:1D:C5:81:F5:D4:90:DB:D9:9B"
)

// RemoteFile 是 remote.json 的样子。Env 里是 DNS 服务商的凭据，名字不带 GERDR_ 前缀
// （`{"CLOUDFLARE_DNS_API_TOKEN": "…"}`），读的时候按 `GERDR_<名字>` 补进进程环境 —— 和直接在环境里
// 给 `GERDR_CLOUDFLARE_DNS_API_TOKEN` 是同一条路（acme.exportEnv）。
type RemoteFile struct {
	RelayURL      string            `json:"relayURL,omitempty"`
	Host          string            `json:"host,omitempty"`
	ACMEDNS       string            `json:"acmeDNS,omitempty"`
	ACMEEmail     string            `json:"acmeEmail,omitempty"`
	ACMEStaging   bool              `json:"acmeStaging,omitempty"`
	TLSCert       string            `json:"tlsCert,omitempty"`
	TLSKey        string            `json:"tlsKey,omitempty"`
	Tailscale     bool              `json:"tailscale,omitempty"`
	TailscaleBin  string            `json:"tailscaleBin,omitempty"`
	TailscaleSock string            `json:"tailscaleSocket,omitempty"`
	DeviceTTLDays *int              `json:"deviceTTLDays,omitempty"`
	ReauthHours   *int              `json:"reauthHours,omitempty"`
	LanPort       *int              `json:"lanPort,omitempty"`
	LanTailnet    *bool             `json:"lanTailnet,omitempty"`
	LanIPv6       *bool             `json:"lanIPv6,omitempty"`
	Direct        bool              `json:"direct,omitempty"`
	URLPort       int               `json:"urlPort,omitempty"`
	PairMinutes   *int              `json:"pairTTLMinutes,omitempty"`
	AndroidCerts  []string          `json:"androidCerts,omitempty"`
	PeerPort      *int              `json:"peerPort,omitempty"`
	PeerRelayURL  string            `json:"peerRelayURL,omitempty"`
	PeerRelayHost string            `json:"peerRelayHost,omitempty"`
	PeerRelayAddr string            `json:"peerRelayAddr,omitempty"`
	Env           map[string]string `json:"env,omitempty"`
}

// RemoteDir：远程访问的全部状态（设备表、passkey、中继身份私钥、ACME 账户和证书）。
func RemoteDir(dir string) string { return filepath.Join(dir, "remote") }

func remotePath(dir string) string { return filepath.Join(RemoteDir(dir), "remote.json") }

func ReadRemoteFile(dir string) (RemoteFile, error) {
	var f RemoteFile
	b, err := os.ReadFile(remotePath(dir))
	if errors.Is(err, os.ErrNotExist) {
		return f, nil
	}
	if err != nil {
		return f, err
	}
	return f, json.Unmarshal(b, &f)
}

func WriteRemoteFile(dir string, f RemoteFile) error {
	if err := os.MkdirAll(RemoteDir(dir), 0o700); err != nil {
		return err
	}
	b, _ := json.MarshalIndent(f, "", "  ")
	tmp := remotePath(dir) + ".tmp"
	if err := os.WriteFile(tmp, b, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, remotePath(dir))
}

// LoadRemote：文件打底，环境变量盖上去。顺带把文件里的 DNS 凭据补进进程环境（只补环境里没有的）。
func LoadRemote(dir string) (Remote, error) {
	f, err := ReadRemoteFile(dir)
	if err != nil {
		return Remote{}, err
	}
	for k, v := range f.Env {
		k = "GERDR_" + strings.TrimPrefix(k, "GERDR_")
		if _, ok := os.LookupEnv(k); !ok {
			_ = os.Setenv(k, v)
		}
	}
	str := func(env, file string) string {
		if v := os.Getenv(env); v != "" {
			return v
		}
		return file
	}
	num := func(env string, file *int, def int) int {
		if v := os.Getenv(env); v != "" {
			if n, err := strconv.Atoi(v); err == nil {
				return n
			}
		}
		if file != nil {
			return *file
		}
		return def
	}
	r := Remote{
		RelayURL:    strings.TrimRight(str("GERDR_RELAY_URL", f.RelayURL), "/"),
		Host:        strings.TrimSuffix(strings.ToLower(str("GERDR_RELAY_HOST", f.Host)), "."),
		ACMEDNS:     str("GERDR_ACME_DNS", f.ACMEDNS),
		ACMEEmail:   str("GERDR_ACME_EMAIL", f.ACMEEmail),
		ACMEStaging: f.ACMEStaging || truthy(os.Getenv("GERDR_ACME_STAGING")),
		TLSCert:     str("GERDR_TLS_CERT", f.TLSCert),
		TLSKey:      str("GERDR_TLS_KEY", f.TLSKey),
	}
	if d := num("GERDR_DEVICE_TTL_DAYS", f.DeviceTTLDays, 90); d > 0 {
		r.DeviceTTL = time.Duration(d) * 24 * time.Hour
	}
	if h := num("GERDR_REAUTH_HOURS", f.ReauthHours, 24); h > 0 {
		r.ReauthAfter = time.Duration(h) * time.Hour
	}
	if m := num("GERDR_PAIR_TTL_MINUTES", f.PairMinutes, 0); m > 0 {
		r.PairTTL = time.Duration(m) * time.Minute
	}
	if p := num("GERDR_LAN_PORT", f.LanPort, DefaultLanPort()); p > 0 && p < 65536 {
		r.LanPort = p
	}
	if p := num("GERDR_PEER_PORT", f.PeerPort, DefaultPeerPort()); p > 0 && p < 65536 {
		r.PeerPort = p
	}
	for _, a := range strings.Split(os.Getenv("GERDR_PEER_ADDRS"), ",") {
		if a = strings.TrimSpace(a); a != "" {
			r.PeerAddrs = append(r.PeerAddrs, a)
		}
	}
	r.PeerRelayURL, r.PeerRelayHost, r.PeerRelayAddr = f.PeerRelayURL, f.PeerRelayHost, f.PeerRelayAddr
	r.Direct, r.Tailscale = f.Direct, f.Tailscale
	r.TailscaleBin, r.TailscaleSocket = f.TailscaleBin, f.TailscaleSock
	if f.URLPort > 0 && f.URLPort < 65536 {
		r.URLPort = f.URLPort
	}
	r.LanTailnet = f.LanTailnet == nil || *f.LanTailnet
	if v := os.Getenv("GERDR_LAN_TAILNET"); v != "" {
		r.LanTailnet = truthy(v)
	}
	r.LanIPv6 = f.LanIPv6 == nil || *f.LanIPv6
	if v := os.Getenv("GERDR_LAN_IPV6"); v != "" {
		r.LanIPv6 = truthy(v)
	}
	r.AndroidCerts = []string{OfficialAndroidCert}
	extra := f.AndroidCerts
	if v := os.Getenv("GERDR_ANDROID_CERTS"); v != "" {
		extra = strings.Split(v, ",")
	}
	for _, c := range extra {
		if c = strings.ToUpper(strings.TrimSpace(c)); c != "" && c != OfficialAndroidCert {
			r.AndroidCerts = append(r.AndroidCerts, c)
		}
	}
	return r, nil
}

// Enabled: remote access is on with a host name and a way in: the relay, or direct access on the LAN port.
func (r Remote) Enabled() bool { return r.Host != "" && (r.RelayURL != "" || r.DirectOn()) }

// DirectOn: direct access is the way in (the relay wins when both are in the file).
func (r Remote) DirectOn() bool { return r.Direct && r.RelayURL == "" && r.LanPort > 0 }

// PublicHost: host[:port] of the address phones open. The bare name through the relay, and in direct access when
// the URL port is 443.
func (r Remote) PublicHost() string {
	if !r.DirectOn() {
		return r.Host
	}
	p := r.URLPort
	if p == 0 {
		p = r.LanPort
	}
	if p == 443 {
		return r.Host
	}
	return net.JoinHostPort(r.Host, strconv.Itoa(p))
}

// TLSProblem：开了远程却没给证书来源。**远程那条路的 TLS 必须在本进程终止**（中继只转密文），
// 而且得是浏览器认的真证书 —— 自签的话手机上每次都是警告页，passkey 也按不动。
func (r Remote) TLSProblem() string {
	if !r.Tailscale && r.ACMEDNS == "" && (r.TLSCert == "" || r.TLSKey == "") {
		return fmt.Sprintf(i18n.S("还差一张 %s 的证书：到「设置 → 远程访问 → 证书」选这个域名的 DNS 服务商（Cloudflare / 阿里云 / 腾讯云…）、"+
			"填它的 API 凭据，Gerdr 会自己去 Let's Encrypt 签；已经有证书的话在同一处指定证书和私钥两个文件",
			"A certificate for %s is still needed: in Settings → Remote access → Certificate, pick the domain's DNS provider (Cloudflare, Alibaba Cloud, Tencent Cloud…) "+
				"and enter its API credentials, and Gerdr will get one from Let's Encrypt. If you already have a certificate, set its certificate and key files there"), r.Host)
	}
	return ""
}
