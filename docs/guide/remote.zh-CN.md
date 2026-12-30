# 远程访问（手机 / 别的电脑）

<sub>[English](remote.md)</sub>

在「设置 → 远程访问」里提供三种并列的连接方式，任选一种即可从手机或其他设备连到这台电脑：

1. **局域网直连（App 扫码）**：同 Wi-Fi 或已连 Tailscale 时，点「**+ 添加设备**」用 Gerdr App 扫码直连，无需登录账号、域名和证书（配好下面的外网地址后，扫码也会自动走外网地址）。
2. **Gerdr Connect**：登录 Google 账号即可在任意网络下连接（打洞直连，打不通时走加密中转），无需域名和自建服务器，支持手机 App 和其他电脑。详见下方「[Gerdr Connect](#gerdr-connect)」。
3. **浏览器访问（自定义域名）**：通过自己的域名、Tailscale 或自建中继（[dialhome](https://github.com/zbysir/dialhome) / frp），同时支持任意浏览器和手机 App 访问。TLS 在本机终止，中继只转密文，新设备用配对码进入，之后可加 **passkey** 或 Face ID / 指纹。本机令牌在远程**不好使**。设计和理由见 [docs/dev/REMOTE.md](../dev/REMOTE.md)。

## 浏览器访问（自定义域名，dialhome）

一次性的准备：

```bash
# 在 dialhome 的网页后台（https://relay.example.com/）里给这台机器出邀请码，或者在 VPS 上：
dialhome invite gerdr.example.com

# 这台机器上：注册，顺带配好证书（DNS-01 自己签，这里以 Cloudflare 为例）
gerdr remote join https://relay.example.com gerdr.example.com <邀请码> \
  --dns cloudflare --env CLOUDFLARE_DNS_API_TOKEN=…
```

它会打出要加的 DNS 记录（A 指到中继、一条 CAA），配置写进 `~/.gerdr/remote/remote.json`，重启 Gerdr 生效（mac App 也认）。

然后：

- **配对**：设置 →「远程访问」→「局域网直连（App 扫码）」→ 点「**+ 添加设备**」（或 `gerdr remote pair`），手机或浏览器扫码就进来了。码 5 分钟、用一次就废。
- **passkey**：在手机上打开的 Gerdr 里，设置 →「远程访问」→ 加一把 passkey。配过对的设备 24 小时没验证要再刷一次。
- **踢设备**：设置里点「踢掉」，或 `gerdr remote devices` / `gerdr remote revoke <id|all>`（all 连 passkey 一起清）。
  轻一点的：`gerdr remote reverify <id>` 不踢掉设备，只让它下次访问时重新验证。
- `gerdr remote status` 看中继连没连上、证书什么时候到期。

也能全用环境变量配（盖过 remote.json）：`GERDR_RELAY_URL`、`GERDR_RELAY_HOST`、`GERDR_ACME_DNS`、`GERDR_<DNS 凭据>`
（比如 `GERDR_CLOUDFLARE_DNS_API_TOKEN`）、`GERDR_ACME_EMAIL`，或者自己给证书 `GERDR_TLS_CERT` / `GERDR_TLS_KEY`；
`GERDR_DEVICE_TTL_DAYS`（默认 90，0 = 永不过期）、`GERDR_REAUTH_HOURS`（默认 24，0 = 不要求）。

## 直接访问（Tailscale、frp、端口转发）代替中继

不走中继：Gerdr 在局域网直连口（7878）上用你域名的证书对外，配对码、passkey 的规则和中继一样。手机怎么连到这台 Mac
是你自己的网络，Gerdr 不关心是哪种。证书照样要（passkey 只在 HTTPS 下能用）；DNS-01 签证书不需要公网连得到这台 Mac。

**用 Tailscale，不要域名**（要配的最少）：

1. Mac 和手机都装 Tailscale，登进同一个 tailnet。在 Tailscale 管理后台的 [DNS 页](https://login.tailscale.com/admin/dns)打开
   *HTTPS Certificates*（MagicDNS 也要开，默认就是开的）。
2. 设置 →「远程访问」→「浏览器访问（自定义域名）」→「设置」→「Tailscale（不用域名）」→ 连接（或 `gerdr remote direct --tailscale`）。Gerdr 用这台 Mac 在 tailnet
   里的名字，证书向 Tailscale 要，它负责续期。
3. 手机开着 Tailscale，打开 `https://<机器名>.<tailnet>.ts.net:7878`，照常配对。

这个名字会出现在公开的证书透明度日志里，所有 Tailscale 的 HTTPS 名字都一样。以后想换成自己的域名，先移除远程访问再重新连（passkey 绑在名字上）。

**用 Tailscale 和自己的域名**（什么都不暴露到公网）：

1. Mac 和手机都装 Tailscale，登进同一个 tailnet。
2. 设置 →「远程访问」→「浏览器访问（自定义域名）」→「设置」→「直接访问」：填域名，「地址里的端口」留空，连接。然后在「证书」里选 DNS 服务商
   （或者 `gerdr remote direct gerdr.example.com --dns cloudflare --env CLOUDFLARE_DNS_API_TOKEN=…`）。
3. 加一条 A 记录：`gerdr.example.com → 这台 Mac 的 Tailscale 地址 100.x.y.z`（设置页和 `gerdr remote status` 里有）。
4. 手机开着 Tailscale，打开 `https://gerdr.example.com:7878`，照常配对。

为什么不需要任何代理：域名本身就指向 tailnet 里的地址，手机上的 Tailscale 是系统级 VPN，浏览器和 App 都连得过去。
Tailscale 关着时这个域名连不上：安卓 App 在家还能走局域网，浏览器不行。地址带端口，是因为 macOS 不让 Gerdr 在具体地址上占 443。

**用 frp 或路由器端口转发**（对外是 443）：

1. 设置 →「远程访问」→「浏览器访问（自定义域名）」→「设置」→「直接访问」：填域名，「地址里的端口」填 `443`（或 `gerdr remote direct gerdr.example.com --url-port 443 …`）。
2. A 记录指向 frps 那台机器（或你的公网 IP），地址就是 `https://gerdr.example.com`。
3. frpc（frps 要有 `vhostHTTPSPort = 443`）：

   ```toml
   [[proxies]]
   name = "gerdr"
   type = "https"                          # 原样转 TLS；别用 https2http 插件
   customDomains = ["gerdr.example.com"]
   localIP = "127.0.0.1"
   localPort = 7878
   transport.proxyProtocolVersion = "v2"   # 可选：Gerdr 能看到真实来源 IP，按 IP 的限速才分得开人
   ```

要知道的：macOS 第一次可能问是否允许 Gerdr 接受传入连接，要允许（不然什么都进不来，也没有报错）。地址带端口时，
安卓 App 里不能直接刷 passkey（安卓只去 443 核对 App），登录改走浏览器批准，或者在 Mac 上「设置 → 远程访问 → 批准 App 登录」输码。

安卓 App 用的是同一份界面，补上浏览器做不到的：在家时局域网直连（origin 不变、TLS 不变）、App 里刷 passkey、后台通知。见 [docs/dev/ANDROID.md](../dev/ANDROID.md)。
[iOS App](../dev/IOS.md) 也一样，只是还没有后台通知（局域网直连要 iOS 17 及以上）。

在手机的其他 App 里点「分享」选 Gerdr，或者用「打开方式」选 Gerdr，就能把文件（压缩包、电子书、PDF……）交给电脑上的 agent：先选放进哪个对话，
文件会传到电脑、放进那个对话的输入框，写好要它做什么再发。iOS App 也一样，只是不能分享链接和文字。

Agent 在等你、做完了、出错了，安卓 App 都会通知，App 关着、手机锁屏也收得到；开关在 App 的「设置 → 通知」。

## Gerdr Connect

没有域名、也不想管中继：在电脑端「设置 → 远程访问 → **Gerdr Connect**」用 Google 账号登录（或 `gerdr connect login`），在手机 App 里点「添加服务器」→「用 Gerdr Connect 连接」登录同一个 Google 账号，选中那台电脑并输入电脑端「显示配对码」给出的 8 位码（旧版 App 只能输 6 位：点码下面的「换成 6 位码」）。之后手机在哪都连得上：网络允许就打洞直连，不行就经中继转（中继只看得到密文）；在家照样走局域网。

两台设备直连不上时，数据走公共线路转发。想用自己的，就在电脑上（不是手机上）在 Gerdr Connect 的「**转发线路**」里点「添加自己的线路」，填 Cloudflare 的 TURN 密钥（Cloudflare 后台 → Realtime → TURN Server），或者选「其他 TURN 服务」，填现成服务或自建服务器的地址、用户名和密码。也可以用命令，密钥从标准输入读：`gerdr connect relay cloudflare <密钥 ID> < token.txt`、`gerdr connect relay turn <地址:端口> <用户名> < password.txt`。保存前会先测试。之后它和公共线路一起备着：手机连上时各测一次速，自动走更快的那条，手机的连接状态里能看到用的是哪条。不想用时关掉它的开关，填过的密钥会留着；流量费算在你自己账上。

## 在这台电脑上控制别的电脑

这台电脑上的 Gerdr 可以把你其他电脑（Mac mini、服务器）上 Gerdr 的会话放进同一个工作区里看和操作。那些电脑不用开远程访问，
不用域名，也不用配证书：和这台在同一个局域网，或者在同一个 tailnet 里就行。那台要是也开着远程访问，你不在同一个网络时会自动走它。两样都没有的，可以接入 dialhome 中继、不用域名：在那台的「设置 → 远程访问 → 其他电脑 → 让别的电脑控制这台」里接入中继（或者 `gerdr host relay <中继地址> <名字> <邀请码>`），之后出的配对串就带上了中继。

1. 在要被控制的那台：设置 → 远程访问 → **其他电脑** →「**让别的电脑控制这台**」→ 复制（或者 `gerdr host invite`）。配对串 5 分钟内有效，用一次就作废。
2. 在这台：设置 → 远程访问 → **其他电脑** →「**+ 添加电脑**」。在同一个局域网里，那台会出现在「附近的电脑」下面：输入它显示的配对码、连上
   （或者 `gerdr host nearby` 再 `gerdr host add <名字> --code <码>`）。不在一个局域网就把整串贴进输入框、连上（或者 `gerdr host add '<配对串>'`）。

不在同一个网络、也不想管中继的话，用 **Gerdr Connect**：两台都在「设置 → 远程访问 → Gerdr Connect」用同一个 Google 账号登录
（或者 `gerdr connect login`）。要被控制的那台点「显示配对码」（`gerdr connect code`），在这台的账号设备列表里对着它点「连接」、
输入那 8 位码（`gerdr connect pair <名字> <码>`）。之后两台打洞直连，打不通就经中继转，中继只看得到密文。
登了同一个账号不等于能互相控制：每台新设备都要配对一次，Google 账号或 Connect 服务器被人拿下也进不了你的电脑。
设计见 [docs/dev/CONNECT.md](../dev/CONNECT.md)。

连上后，那台的设备列表里会多一台「Gerdr · <这台电脑>」，在那里踢掉就断开。这台电脑上读得到文件的东西（包括 agent）都能在它控制的电脑上跑命令；
反过来不行。设计见 [docs/dev/MULTIHOST.md](../dev/MULTIHOST.md)。
