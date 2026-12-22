# 远程访问：云端中继 + 配对码 + passkey

照搬 herdr-web 的那一套（它的 `docs/dev/SECURITY.md` 和 `docs/dev/RELAY.md` 是完整的设计理由，动这块之前
先读那两份）。这里只写 Gerdr 和它**不一样**的地方，以及搬过来时会静默出错的几条。

```
 手机浏览器 ──TLS──▶ dialhome（VPS）──按 SNI 原样转──▶ gerdr 的隧道（主动连出去的 WebSocket + yamux）
 https://gerdr.example.com        不解密                      TLS 在这里终止 → server.RemoteHandler → remoteGuard
```

代码：`internal/auth`（设备表 / 配对码 / passkey / 限速，照 herdr-web）、`github.com/zbysir/dialhome/relay`（中继的主机那半边，
import 的；中继本身也在 dialhome 仓库里 —— 原来这里抄了一份主机侧，2026-10-30 中继拆成独立项目后改成 import，
协议只在一处定义）、`internal/acme`（DNS-01 签证书）、`internal/remote`（把上面拼起来）、`internal/server/remoteapi.go`
（远程的门 + `/api/remote/*`）、`internal/server/pairpage.html`（配对页）、`cmd/gerdr/remote.go`（`gerdr remote …`）、
界面 `ui/src/components/RemoteSettings.tsx` + `ui/src/lib/passkey.ts`。

## 中继能拿到什么

和 herdr-web 一样，**按中继那台 VPS 已经被人拿下来设计**：设备表、passkey 公钥、证书私钥、DNS token 都在本机；
中继只读 ClientHello 里的 SNI，后面的字节原样转。它能做的只剩断网、看元数据，以及**占着这个域名的 IP 自己去签一张证书
做中间人** —— 靠 DNS 上一条 CAA 堵：

```
CAA 0 issue "letsencrypt.org; accounturi=<这台机器的 ACME 账户>; validationmethods=dns-01"
```

Gerdr 有**自己的** ACME 账户（`~/.gerdr/remote/acme/account.json`），和同一台机器上的 herdr-web 不是同一个：已经有一条
CAA 覆盖到这个名字（比如挂在上一级）时，要**再加一条** issue，不然 Gerdr 签不下证书。`gerdr remote status` 打出 accounturi。
CAA 不配一切照常工作，只是中继多了一个后门，没有任何症状。

The settings page has a one-click button that writes this record with the stored DNS credentials
(`POST /api/remote/cert/caa`, local only, `internal/acme/caa*.go`). lego only manages TXT records, so each provider
has its own small client there, built on the SDK lego already links. It never touches other CAA values on the name
(another machine may be issuing for it); Route 53 and Huawei Cloud keep all values of a name in one record set, so
there it reads the set and writes it back with ours appended. Only Cloudflare and DigitalOcean have a fake-API test;
the SDK-based ones (AliDNS, DNSPod, Route 53, Huawei) were not exercised against the real APIs.

### The host's A record

Phones connect to the host name, so it must point at the relay VPS. The settings page checks this under the address
(`GET /api/remote/dns/host`, local only) and, with a DNS provider configured for the certificate, writes it
(`POST`, the same per-provider clients as CAA, `acme.SetA`). Things that look like they'd work and don't:

- **A, not a CNAME to the relay's name.** A CNAME can't share its name with the CAA record, and CAA lookups follow
  the alias: the relay's owner would decide who may issue for this name, which is what CAA is there to prevent.
  The cost: if the relay changes IP, the record has to be fixed again (the page then says it points elsewhere).
- **Our A record is the only one on the name.** Writing it removes the other A records there (another address would
  send some phones elsewhere); on Cloudflare an A record with the proxy on counts as wrong (Cloudflare would end TLS,
  the relay only routes by SNI) and gets the proxy turned off. AAAA records are left alone.
- **IPs come from DNS-over-HTTPS, not the system resolver** (`acme.LookupA`): with a proxy in fake-IP mode (Clash,
  Surge…) the system resolver answers 198.18.x.x, which would get written into DNS as the relay's IP.
- **A CAA on the name switches off a wildcard A for it** (a name with any record of its own no longer matches `*.`).
  Adding CAA through the button on a host that relied on `*.example.com` makes it stop resolving; the A check then
  shows it missing.

中继那边的 SNI 路由（Traefik 的 `HostSNI` 规则之类）也要放行 Gerdr 的名字 —— 漏了的表现是「注册成功、隧道已连上、
手机打不开」，Gerdr 这边一个字都不报。

## Direct access instead of the relay

`gerdr remote direct <host> [--url-port N]` or Settings → Remote access → "Direct access": no relay, no invite
code. The LAN port (`lanPort`, default 7878) becomes the way in and serves **any** peer, with the same certificate,
handler and "remote" stamp as the relay path. How phones get to it is the person's own network, and Gerdr doesn't
model it: Tailscale, frp, a router's port forward all look the same from here. `config.Remote.Direct`, `URLPort`;
`Enabled()` is host + (relay or direct).

- **Why no gate**: the relay path is open to the whole internet too; what keeps people out is the device cookie,
  passkeys and the Host whitelist, and those apply here unchanged. The LAN port's "local network only" check is
  for the LAN shortcut beside the relay (an exposed port there is a mistake worth an alert); in direct access
  exposing it is the point. An earlier version special-cased each network instead (a 127.0.0.1 port just for frp
  that required a PROXY header, a Tailscale-only mode); that was Gerdr modelling the person's network, and dropped.
- **The certificate is still needed** (passkeys need a secure context, the device cookie is Secure, frp crosses
  the internet). DNS-01 doesn't need this Mac reachable, so it works on a tailnet too.
- **The port in the address** (`URLPort`, `PublicHost`): empty = the LAN port, so with Tailscale phones open
  `https://<host>:7878` and the A record holds this Mac's 100.x address. Not 443 there because macOS only lets an
  unprivileged process bind ports below 1024 on the wildcard address, and something else (OrbStack…) often holds
  `*:443`. With frp / a port forward facing the internet on 443, `--url-port 443` drops the port. The Host
  whitelist accepts that exact host:port, and the passkey origins include it (the RPID is the bare name; ports
  don't matter to it). Android's in-App passkeys fetch `assetlinks.json` from 443 only, so with a port in the
  address the App falls back to the browser approval (device flow). The browser needs no proxy for that: the name
  resolves to the tailnet address and Tailscale is a system VPN. With Tailscale off at home, the App still gets in
  over the LAN (LanRoute) but the browser can't, so the approval page doesn't open; approving the code on the Mac
  (Settings → Remote access → approve App sign-in) still works.
- **PROXY protocol, optional, loopback only** (`proxyFromLoopback` in lan.go): frpc dials from 127.0.0.1, so
  without a header everyone through frp is one client to the per-IP limits on pairing codes and passkeys. A
  header is read when a local process sends one (frpc `transport.proxyProtocolVersion = "v2"`), never from
  another address (anyone could write any IP into it). frps must pass TLS through: `type = "https"` or `"tcp"`,
  never the https2http plugin (frps would hold the plaintext and the cookies).
- The A-record check on the settings page is relay-only: in direct access Gerdr doesn't know where the name should
  point. The connect form shows this Mac's Tailscale address as a hint.
- Connecting directly drops a relay address left in remote.json; removing clears `direct` / `urlPort`.

## Tailscale: direct access without a domain

`gerdr remote direct --tailscale`, or "Tailscale (no domain)" first in the connect form when this machine has a
ready tailnet (`GET /api/remote/tailscale`). The fallback for people who don't want to buy a domain and hand over
DNS credentials: the host is this machine's tailnet name (`<machine>.<tailnet>.ts.net`, MagicDNS resolves it to
the 100.x address on the phone) and the certificate comes from tailscaled (`remote.json` `tailscale: true`,
`internal/tailscale`). The rest is direct access unchanged: the LAN port, `https://<name>:7878`.

- **The CLI, not tailscale.com's LocalAPI client**: the CLI already finds the daemon on each platform (the Mac
  GUI app's LocalAPI sits behind a port + token), and the module is a big dependency for two calls. Looked up on
  the login PATH, then `/Applications/Tailscale.app/Contents/MacOS/Tailscale` (the GUI binary is the CLI when given
  arguments), Homebrew, Program Files.
- **Every CLI is tried, with tailscaled's socket**: a CLI-only install (tailscaled run by hand, often
  `--socket=…` / userspace networking) is invisible to a CLI looking at the default socket, which says "failed to
  connect to local tailscaled" though it runs. So `--socket` is read off the running tailscaled (`ps`), each
  `tailscale` on the login PATH and the usual install paths is tried, and the first that answers is kept. Failing
  that, the CLI path / socket can be set by hand (connect form, `--tailscale-bin` / `--tailscale-socket`,
  remote.json `tailscaleBin` / `tailscaleSocket`, `GERDR_TAILSCALE_BIN` / `_SOCKET`); errors keep the CLI's words.
- **`--cert-file - --key-file -`**: the Mac App Store build's CLI is sandboxed and writes files into its container,
  not where it's told. Both on stdout come out as the chain then the key; `tailscale.split` separates them.
- **Renewal is tailscaled's**: it caches the cert and renews it; we ask again every 12 h and rewrite the files only
  when the bytes changed (the TLS side reloads on mtime; key first, cert last).
- **Trust**: Tailscale (its DNS for the ACME challenge) could get a certificate for the name, which the CAA rule
  above prevents for a domain of one's own. Acceptable for the fallback: the traffic already rides Tailscale's
  coordination. No CAA / A-record checks are shown for it.
- HTTPS certificates are off per tailnet by default; `Detect` reports that (empty `CertDomains`) with the admin
  page link, and only the tailnet admin can turn it on. The name goes into public CT logs.
- Android's in-App passkeys need 443 (`assetlinks.json`), so the App uses the browser approval here, as for any
  direct address with a port.
- Remove (`Disconnect`) clears `tailscale` along with the host: the source only fits that name. Switching the
  certificate to a DNS provider or files clears it too; `SaveCert` with `tailscale` refuses a host that isn't the
  tailnet name.
- Not verified end to end on a real tailnet yet (no Tailscale on the dev Mac): the stdout format and the status
  fields are from tailscale's cmd/tailscale/cli/cert.go and `status --json`.

## 两条路两套凭据（和 herdr-web 最大的不同）

herdr-web 只有一套设备凭据；Gerdr 本来就有一把令牌（`~/.gerdr/token`），mac App、`gerdr session`、agent 自己都靠它，
而且它是**agent 读得到的明文**。所以：

| | 本机口（127.0.0.1:7870） | 远程口（中继隧道） |
|---|---|---|
| 认什么 | 令牌（cookie / Bearer） | **只认**设备 cookie（`gerdr_dev`，配对码或 passkey 换来的） |
| 令牌 | 认 | **不认**，`/auth?token=` 也 403 |
| 出配对码 | 能 | 403 |
| 加 passkey | 409（origin 不是 RPID） | 能（要 step-up） |
| 没认证时拿到什么 | 401 | 配对页；`/_ui/`、`/_esm/`、`/api/`、`/ws` 一律 401 |

判据是**请求落在哪个监听上**（`auth.MarkRemote`，只有隧道上那个 http.Server 盖章），不看源 IP、不看 Host：隧道里的
源地址是中继说的，Host 是客户端写的。

为什么远程不认令牌：令牌被 prompt injection 读走是日常风险；它要是在远程也好使，读走就等于整个互联网上的一个 shell。
远程那条路上的凭据只在设备的 HttpOnly cookie 里，磁盘上只有哈希。

为什么没认证只给一页自带的配对页、不给 React 界面：界面源码是 agent 能改的东西，`/_esm/` 是一个会往磁盘里缓存任意
npm 包的代理 —— 都不该对没配过对的人开放。

## 配对码只在本机出

和 herdr-web §11 同一个理由：配对码造的是一份**不随创造者一起被撤销**的凭据，远程能出码的话，手机被人拿去一次就能
留下一台你踢不掉的设备。所以 `/api/remote/pair-code` 只在本机口上，`gerdr remote pair` 也是调它。

`gerdr remote …` **不在** `sysenv.SafeGerdrCLI` 的自动放行里（那里只有 session / ui）：agent 跑一下 `gerdr remote pair`
就能给外面的人出一个码，每次都要过人的眼。agent 拿令牌直接 curl 那个口也一样要审批 —— 这一条挡不住
`bypassPermissions` 模式下的 agent，能挡住的只有「别让它悄悄地做」。

**A paired device is a device like any other** (since 2026-12-04, the user's call: passkeys and Face ID are
optional, extra protection added when wanted). It used to be temporary (`auth.Device.Temp`): 30 minutes from the
pairing, not renewed, until it bound a factor, which forced a passkey or Face ID on every phone and browser. That is
still there, off by default: `GERDR_PAIR_TTL_MINUTES` / remote.json `pairTTLMinutes` > 0 brings it back, and then a
device becomes permanent when it binds a passkey (`MarkVerified`) or the phone App's key behind Face ID / a
fingerprint (`SetAppKey`). What still bounds a code: it lasts 5 minutes, works once, and only the computer mints it;
a device lasts `deviceTTLDays` (90) unused and can be kicked from the device list.

**Lending a device** (2026-12-04, the user's ask: hand a phone to someone for a while): "Add a device" picks a
validity (until removed / 1 day / 30 minutes; `gerdr remote pair --for 1d`). The code carries it
(`auth.MintCodeFor`, `pairCode.ttl`) and the device it pairs is temporary until then, not renewed, and `Fixed`: a
passkey or an App key bound on it doesn't make it permanent (`MarkVerified` / `SetAppKey` skip it), so the person it
was lent to can't keep it. The UI doesn't offer to keep it (whoami `fixed`). Picking another validity mints a new
code and voids the previous one (`replace`, `DropCode`).

**The pairing itself is the step-up** (since 2026-11-16, the user's call): the code is minted by the person at the
computer, so `Redeem` writes `PasskeyAt` as well as `VerifiedAt`, and for `StepUpWindow` (5 min) the new device may
add a passkey or register an App key without asking the computer again. Before, a phone that had just paired was
sent back to the computer to approve its own passkey, and the iOS App (no passkeys in the App, and temporary
devices couldn't register an App key) dropped out after 30 minutes with no way to stay. The cost: a photographed
code used within those minutes can bind a factor and stay, until the device is kicked. Past the window, step-up is
as before (an existing passkey or a local approval): a stolen cookie still can't add a passkey.

**Keeping the device is the person's choice** (2026-11-17, the user's call: sometimes a phone is only wanted for one
job). Right after a pairing the UI asks once (`KeepDevice.tsx`, whoami `temp` + `appKeyFresh`, remembered per device
in localStorage): add a passkey in a browser, or turn on the App's Face ID / fingerprint key in the phone Apps
(`enroll`, then one `appkey` signature so the prompt is seen). "No" leaves it temporary. Before, the App enrolled
its key silently after every pairing, which made every phone permanent. Settings → Remote access can do it later;
past the window the computer approves first, and that approval (`PasskeyAt`) counts for the App key too
(`auth.AppKeyFresh`), since the iOS App has no passkey to prove itself with. The iOS App's "add in browser"
mints a handoff link (`auth/handoff.go`, `POST /api/remote/handoff`, `/?handoff=`): single use, 2 minutes, it
signs Safari in as a new device exactly as fresh as the App, and opens Settings → Remote access there.

**Re-verification waits for a break** (`auth.ReauthNeeded`). `reauthHours` (24) is soft: once it has passed, a
device in use carries on, and is asked when it comes back after a break (`ReauthIdle`, 30 min with no request and
no open remote UI; the /ws closing counts as the last use, `Store.Touch`). Twice that (48 h) is hard, asked even
mid-use. Before, the deadline fell at the same hour each day, in the middle of work (user report). **Only a device's
own factors count** (`Passkeys.CountFor`: passkeys it registered or signed in with, and its App key): a device with
one re-verifies with it; one with neither isn't asked, since passkeys are optional and it would have nothing to do
it with. Before, any passkey registered anywhere made every device without one of its own drop out after a day.

## 远程起不来不拦启动

herdr-web 配错了宁可拒绝启动（远程就是它的全部）。Gerdr 的主界面在本机，mac App 起不来就什么都用不了，所以：证书签不下来、
没 join 过、中继连不上，都只记在 `remote.Status` 里（设置 →「远程访问」、`gerdr remote status`）。第一次签证书要等 DNS
传播（一两分钟），在后台等，不拖启动。

## 配置能写在文件里

服务配置别处一律只走环境变量，这块例外：`~/.gerdr/remote/remote.json`（0600，`gerdr remote join` 写）。mac App 从 Finder
起，拿不到 shell 里 export 的变量。环境变量照样能给、盖过文件。文件里的 DNS 凭据按 `GERDR_<名字>` 补进进程环境，
GERDR_* 本来就不往 agent 的环境里传（`sysenv.ChildEnv`）；acme 把脱了前缀的那份（lego 要读光秃秃的名字）在建完 provider
之后立刻撤掉，不然它会被之后起的 agent 继承。

证书来源（DNS 服务商 + 凭据，或两个证书文件）在设置 →「远程访问」→「证书」里填（`/api/remote/cert`，**只在本机口**：
里面有 DNS 密钥），存进 remote.json，`remote.SetCert` 把远程那条路当场重来，不用重启。读回去只给凭据的名字不给值，
表单留空 = 沿用；换服务商时别家的凭据从文件里删掉。所以 `join` 不再强制要 `--dns` / `--cert`。
服务商的表单字段和「凭据去哪儿拿」在 `acme.providers` 一张表里（`acme_test.go` 钉着它和 `dnsNamespaces` 对得上）。

连上 / 移除中继也在设置页（`/api/remote/connect` `disconnect`，同样**只在本机口**：远程移除等于把自己锁在门外），
`remote.Service.Connect` / `Disconnect` 改完 remote.json 走 `Reload` 整条重来，不用重启；`gerdr remote join` 写完文件也调
`/api/remote/reload` 通知在跑的 Gerdr。几条要守住的：

- **`Service.cfg` 运行中会整份换掉**，读一律走 `Config()`（持锁拷一份）。直接读字段就是数据竞争，`go test -race` 才看得出来。
- **passkey 的 RPID 跟着主机名换**（`Passkeys.SetRP`）。`Available()` 和 ceremony 里判 `p.w` 都在锁里 —— 先判再上锁的话，
  两步之间被换成 nil 就是空指针。
- **移除 = 设备 + passkey 全清**（`RevokeEverything`），中继地址和证书来源留着方便下次连。不清的话，几个月后重新连上（可能
  换了名字）那些凭据突然又好使，已经没人记得给过谁。换地址就是先移除再连；连一个和文件里不同的名字时也清 passkey（绑在旧域名上，一把都用不了）。
- 中继那边的注册删不掉（协议里没有注销，协议也不能改），没有本机身份私钥签名别人也连不上，要清在 VPS 上清。
- 地址由环境变量 `GERDR_RELAY_URL` / `GERDR_RELAY_HOST` 给时（它们盖过文件），连接 / 移除直接拒（`envLocked`），不然点了什么都不变。

**坑：写在 `~/.zshenv` / `.zshrc` 里的 `GERDR_*` App 看不到**（从访达起不读 shell 配置；`sysenv.AdoptLoginPath`
只捞 PATH）。终端里起的 Gerdr 看得到、App 里看不到，表现是「明明配了，App 里还说缺证书」—— 用设置页那一处。

## 照搬过来时要守住的几条（都在 herdr-web 踩过）

- **中继协议在 dialhome 那边定义、那边测**（`relay/relay_test.go` 是真中继 + 真主机两头对着跑），这里不再有自己的一份。
- `relay.srcConn` 把 yamux 的超时错误换成 `os.ErrDeadlineExceeded`：不换的话 crypto/tls 把它当永久错误记住，**隧道上的
  WebSocket 连上就断**，普通请求一切正常。
- step-up 判 `PasskeyAt` 不判 `VerifiedAt`：配对会把 VerifiedAt 设成当下，按它判的话刚拿码进来的人天然新鲜，可以给自己留一把 passkey。
- step-up 只能用已有 passkey 做的话，**新手机永远加不上 passkey**：它上面一把都没有，系统只弹「未发现任何通行密钥」
  （实测 Android Edge）。所以还有一条「到电脑上批准」（`auth/approve.go`）：远程设备发起请求，本机设置页（和一条通知）
  显示请求 + 四位核对码，点批准 → `Store.GrantStepUp` 给那台设备写 PasskeyAt。批准和待批列表只在本机口 —— 远程能批的话，
  偷来的 cookie 自己批自己。批准之后手机上还要人再点一下才注册：WebAuthn 的 create 要用户手势，轮询到了直接调会被拒。
- **Passkeys belong to the device that added them** (`Passkey.Device`, passkeys.json `v: 2`, 2026-11-17, the
  user's call): Settings → Remote access lists devices only, a passkey shows as a tag on its device, and revoking a
  device deletes the passkeys it added (`auth.RevokeDevice`, also `gerdr remote revoke`), since a passkey sign-in
  needs no credential and would bring a kicked device straight back. Version 1 files (no device on any passkey)
  load empty: those passkeys are dropped once on upgrade. A passkey synced to another device (iCloud / Google) that
  signs *that* device in or verifies it belongs to it too (`UsedBy`, `Passkeys.Link` in login/finish), so revoking
  either device deletes it; the other device then can't use it to re-verify. `gerdr remote passkeys` still lists /
  deletes them one by one.
- 「全部踢掉」连 passkey 一起清（`auth.RevokeEverything`）：passkey 登录不要求认证，只清设备的话留着的 passkey 立刻换回一份新凭据。
- passkey 能不能用按**请求的 Host** 算（`passkeyOK`），本机口上那几个口 409，界面上不画按钮。
- `NotAllowedError` 不等于取消：700ms 内回来的照旧报出来（`lib/passkey.ts`、配对页里同一段）。
- 配对页进去用 `location.replace("/")`：SameSite=Strict 的 cookie 在「从别的 app 点链接进来」那一下不带，页面拿到的是配对页，
  whoami（同源 fetch）会带上 cookie 认出来，再发一次同源导航才进得去。
- 设备 cookie 一律 `Secure`：远程那条路一定是 https。
- 限速要管住**并发**：`Gate.Check` 只在请求进来时看一眼、失败是验完才记，同一时刻打进来的一批猜测会全部通过、各猜一次
  （herdr-web 那份照搬过来就有这个洞）。所以 `gateCheck` 先 `Enter`（同一个 IP 同时只一次在验，拿不到直接 429，不排队），
  验的那几毫秒再占一个全局名额（`MaxInflight`，换着 IP 并发也有上限；退避的睡眠不占，不然被罚的 IP 睡着就把名额占满了）。
  熔断前最多大约 `GlobalTrip + MaxInflight` 次猜测，对 31⁸ 的码空间可以忽略。`TestRemotePairConcurrentGuesses` 钉着。

## File links: the one cookie-less door

`/f/<token>/<name>` (`internal/server/filelink.go`) is the only path besides the pair page that answers without a
device cookie (`remotePublic`). It exists for the file viewer's "open externally" button in the Android / desktop
App: those hand the address to the system browser, which has no cookie, so a plain `/api/fs/raw` link is a 401
there. The page first gets a link from `POST /api/fs/link` (normal auth), and then the token is the credential:

- random, in memory only (a restart revokes all of them), bound to one file, issued only to a signed-in device;
- valid 5 minutes from issue, flat, opened or not (a video still seeking after that has to be opened again);
- at most 1000 live at once.

Whoever gets the URL in that window can read that one file, which is why the page never shows or copies it. Don't
widen it: no directory links, no reuse across files, no extending the life.

## Local ports through the relay

An agent starts a dev server and says "open http://localhost:8765"; on a phone that is the phone's own localhost.
With remote access on, that port is at `https://8765.<host>/`, behind Gerdr's sign-in (`internal/portproxy`,
`server/portapi.go`, `ui/src/lib/portlink.ts`). Ported from herdr-web's port proxy (its docs/dev/PORT-PROXY.md has
the original reasoning), which has run since 2026-10.

```
phone ──TLS, SNI 8765.gerdr.example.com──▶ dialhome (portParent: digits.<host> → <host>'s tunnel)
      ──▶ gerdr: wildcard cert by SNI → withPorts (before guard) → portproxy → http://127.0.0.1:8765, Host localhost:8765
```

- **One subdomain per port, never the main origin.** The proxied page is the agent's, running any JS; on Gerdr's
  origin it could call /api/ with the device cookie. A path prefix (`/_p/8765/`) is rejected for that, and because
  dev servers' absolute paths and HMR sockets don't work under a prefix.
- **Sign-in is borrowed from the main site.** Not signed in on the subdomain → `https://<host>/_port/8765?to=…` →
  remoteGuard as usual (pairing page if needed, which comes back to `/_port/` once in: pairpage.html `enter`) → a
  60 s, single-use, port-bound ticket → `https://8765.<host>/_gerdr/auth?t=…` → a `__Host-gerdr_port` cookie for
  that subdomain only, in memory only. Every request checks the device again (`auth.IdentByID` + `reauthNeeded`), so
  revoking a device or it falling due to verify ends its subdomains at once. Tickets don't make devices (the
  handoff link would add a device row per port).
- **The phone Apps open links in the system browser**, which has no device cookie, so the redirect would end on the
  pairing page. There the page mints the ticket itself (`POST /api/port-link`, the App's cookie + X-Gerdr) and
  hands the ticketed address to the browser. In a plain browser the link goes to `/_port/` in a new tab instead.
- **Links switch only on remote pages**: hello carries `portDomain` only through the remote listeners. Chat links
  (`ChatHost.onLink`), a whole URL in backticks (the chat package makes those links), terminal links. A session on
  another computer (multi-host) keeps its links: its localhost is that computer's.
- **Frames inside the page** (a panel showing an editor that runs on the computer): hello's `portFrameDomain` says
  where, and `POST /api/port-link {port, to, frame: true}` mints the address. It is always a subdomain of the page's
  own name, so that the frame is same-site and its cookie is sent. For the phone App on the peer port that is
  `<port>.<fp prefix>.gerdr.invalid` (`appPortProxies`), not `portDomain`, which stays the public name for the system
  browser. The App has to route those names and accept the pinned certificate there, and says so with
  `GerdrPortFrames/` in its User-Agent; without it (an older Android App, iOS) the field is absent. `portFrames: true`
  is the older field, for panels that put the frame under `portDomain`. Before 2026-12-22 the peer port had neither,
  and a panel told an up-to-date computer to update.
- **The certificate**: `*.<host>` is a second ACME certificate, issued after the main one (both answer the same
  `_acme-challenge` name) and kept apart from it: failing to get it (an `issuewild` CAA that forbids it, DNS) only
  shows in `gerdr remote status` and leaves the main site alone. Adding it to the main certificate instead would
  reissue everyone's and make the main site depend on it. Certificate files or a Tailscale certificate: the proxy is
  on only when that certificate already covers `<digits>.<host>`. The CAA record the settings button writes is an
  `issue`, which also covers wildcards when there is no `issuewild`.
- **DNS and the relay**: `*.<host>` has to point where `<host>` does (no button for it yet), and a relay with
  Traefik in front needs `HostSNIRegexp(^[0-9]+\.<host>$)` beside the host's rule. The relay itself routes these
  names since dialhome's `portParent`.
- **Ports**: 1024–65535, minus Gerdr's own (`Server.Port`, the LAN port). Not "only ports a session listens on": the
  device is past Gerdr's sign-in, and behind that is a shell.

Things that fail silently (from herdr-web):

- Dev servers refuse unknown Hosts (Vite 5: "Blocked request") and Vite's HMR checks Origin: both go out as
  `localhost:<port>`. A redirect to `http://localhost:<port>/…` comes back as the subdomain.
- The subdomain cookie is never passed to the proxied server (`stripCookie`): it is a credential, the server is the agent's.
- The proxied page is same-site with Gerdr (another subdomain): same-site requests carry the main site's
  SameSite=Strict cookie. What stops them is load-bearing: writes need `X-Gerdr` + same Origin (remoteGuard), and the
  WebSocket upgraders check Origin. Don't loosen either.
- Passkey phishing: a subdomain page may ask for a passkey with RP ID `<host>` and the prompt looks normal. The
  server checks clientData's origin against `relyingParty`'s list, which must never include port subdomains.
- Other same-site sites reading a dev server with credentialed CORS: requests with an Origin that isn't one of
  our port subdomains are refused (`ownOrigin`).
- Not closed (as in herdr-web): JS on a subdomain can set a `Domain=<host>` cookie named `gerdr_dev` that shadows the
  real one, signing the main site out (mischief, nothing read). The fix is a `__Host-` name for the device cookie,
  which needs a migration with the Apps.

## Remote screen

Settings → Remote access → "Control this computer remotely" (`config.remoteScreen`, off by default): a phone sees the Mac's
main display and clicks / types on it, for the odd "open that app and type its password" job. Code: `internal/screen`,
`internal/server/screenapi.go` + `screenstream.go`, `ui/src/components/RemoteScreen.tsx`.

The goal is "the result of a tap shows within ~300 ms", so the picture is streamed, not polled:

- `GET /api/screen/stream` is a WebSocket. Inputs go up on it; after each one the backend captures at +40, 150, 300,
  600 ms… (`screenBurst`), then once a second. Each capture is diffed against what this viewer already has: the
  picture (shrunk to the chosen width) is cut into 64 px tiles, each run of changed tiles in a tile row goes out as
  one JPEG, the page pastes them onto a canvas. Nothing changed = nothing sent (a keepalive every 10 s). More than
  60% changed = one whole picture. Measured locally on a 4K screen: input → frame 100–180 ms before the relay's
  round trip, a typing / menu change ~5–20 KB against ~110 KB for the whole picture.
- Capture is `CGDisplayCreateImage` in-process (~25–40 ms for 3840×2160, no file) instead of `screencapture`
  (~130 ms + a PNG to decode). It is deprecated (ScreenCaptureKit replaces it, an async ObjC API out of reach without
  cgo) but exported on macOS 26; it is looked up with `Dlsym` and `screencapture` is the fallback. The grab has no
  pointer in it, so each frame carries the pointer position and the page draws it.
- No permessage-deflate on this socket: JPEG doesn't compress and deflating costs CPU on the latency path.
- Anything that animates (a video, the lock screen's aerial wallpaper, a spinner) is a changed region every second.
  The lock screen / login window don't take synthetic events from a user process anyway.
- `GET /api/screen/shot` (one whole JPEG) and `POST /api/screen/input` stay for scripts and as the page's fallback
  while the socket reconnects.

- **Allowed from remote devices** (that's the point). It adds no power: a paired device can already run anything in
  a terminal. Asking macOS for the grants (`POST /api/screen/request-access`) is local only in `remoteGuard`: its
  prompts show on the Mac's screen. The switch is read from config.json on every request, so turning it off is instant.
- Typed text is often a password: never log `/api/screen/input` bodies.
- Zoom is continuous (1–8×): two-finger pinch on touch screens (handled by hand; the box has
  `touch-action: pan-x pan-y` so the browser pans with one finger but doesn't zoom the page), ⌃-wheel / trackpad
  pinch on desktop, ± buttons. The spot under the fingers stays put; a click right after a pinch is dropped.
- Picture quality is per device (localStorage `gerdr.screenQuality`): Data saver 1280px / q45, Standard 1600 / q60,
  Sharp 2400 / q75; zoomed to 2× or more, at least 2400px wide (the page sends `{t:"cfg"}`, the next frame is whole).
- Input = CoreGraphics events posted from the gerdr process via **purego** (no cgo: release builds cross-compile with CGO off). Things that silently fail:
  - JXA (`osascript -l JavaScript`) can post mouse events, but `CGEventKeyboardSetUnicodeString` through its bridge
    does nothing (the event stays "a"), so typing arbitrary text that way is impossible. That's why purego.
  - `CGEventCreateScrollWheelEvent` is variadic; Apple's arm64 ABI passes variadic args on the stack, which purego's
    plain call doesn't. Use `CGEventCreateScrollWheelEvent2` (macOS 13+).
  - Without Screen Recording, capture fails ("could not create image from display") or shows only the wallpaper; without Accessibility, posted events are dropped with no error. Both are checked up front
    (`CGPreflightScreenCaptureAccess`, `CGPreflightPostEventAccess`) so the UI can say which is missing.
- **Which entry macOS checks (read from the system TCC.db, after hours of guessing):** Screen Recording is
  attributed to the *App bundle containing the binary*, client `io.github.zbysir.gerdr` (Gerdr.app), even for the
  launchd service `gerdr --service`. Accessibility is checked against the binary itself, client
  `/Applications/Gerdr.app/Contents/Resources/gerdr` (shown as "gerdr", terminal icon). Granting Screen Recording
  to "gerdr" stores an allowed path record that is never consulted: it looks granted and capture still fails.
  So: **Screen Recording → Gerdr.app, Accessibility → gerdr.**
- Ad-hoc signed, both records hold a cdhash requirement, voided by every rebuild while System Settings still shows
  them on (toggling a stale entry rebinds nothing: remove it with − and add again). So local builds sign with a
  fixed self-signed identity (`make signing-id` once; `desktop/sign-id.sh`, used by `desktop/build.sh` for the
  backend, identifier `io.github.zbysir.gerdr.backend`, and by `adhoc-sign.js` for the App): the requirement
  becomes `identifier … and certificate leaf = H"…"` and survives rebuilds. No identity on the machine = ad-hoc as
  before. Releases sign with the same identity: release.yml imports it from the Secrets
  `GERDR_MAC_SIGN_P12_B64` / `GERDR_MAC_SIGN_P12_PASS` (a p12 holding only that identity) and fails without them, so
  update-only backends and dmgs keep everyone's grants. Whoever holds that key can ship binaries that inherit those
  grants: treat it like the Android release key. Gatekeeper treats a self-signed App like an ad-hoc one.
- `tccutil reset ScreenCapture io.github.zbysir.gerdr` clears the App's record (e.g. after a denied prompt). tccutil
  can't address the path record ("No such bundle identifier"), and without an id it resets every app.
- A process caches what it learned about its grants: after switching Accessibility on, `CGPreflightPostEventAccess`
  stayed false in the running backend while a fresh process got true; Screen Recording likewise needs a restart.
  So after granting, the service has to restart (`launchctl kickstart -k gui/$UID/io.github.zbysir.gerdr`, which
  cuts every running turn: the user does it when idle).
- Main display only; the lock screen / login window don't take synthetic events from a user process.

## 没做的

- 端到端（真中继（dialhome）+ 真证书 + 手机）只能部署之后验：假中继的测试管协议格式，不管 Traefik 路由、CAA、证书链。
- CT 日志巡检、审计日志、令牌轮换。
- 安卓 App（局域网直连、App 里刷 passkey、device flow 退路、后台通知）见 [ANDROID.md](ANDROID.md)。
- iOS App (passkeys through the browser for any domain; re-verifying with a Secure Enclave App key and Face ID, a
  third presence proof next to passkeys and approvals: `internal/auth/appkey.go`) in [IOS.md](IOS.md).
