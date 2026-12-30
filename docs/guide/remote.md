# Remote access

<sub>[简体中文](remote.zh-CN.md)</sub>

Settings → Remote access offers three ways to connect side by side—pick the one that fits your setup:

1. **Local network (App QR)** — click **Add a device** and scan with the Gerdr App on the same Wi-Fi or Tailscale. No sign-in, domain, or certificate needed (once you configure a domain or relay below, the same QR uses it automatically).
2. **Gerdr Connect** — sign in with Google to connect from phones and other computers across any network via P2P hole punching or encrypted relay, with no domain or self-hosted server. See [Gerdr Connect](#gerdr-connect) below.
3. **Browser access (custom domain)** — use your own domain, Tailscale, or a cloud relay ([dialhome](https://github.com/zbysir/dialhome)) / frp to open Gerdr in **any browser** as well as the App. TLS terminates on this machine; the relay only forwards ciphertext. A new device gets in with a **pairing code**, then adds a **passkey** or Face ID / fingerprint. The local token does **not** work remotely. Design and reasoning: [docs/dev/REMOTE.md](../dev/REMOTE.md).

## Browser access (custom domain, dialhome)

One-time setup:

```bash
# in the dialhome web admin (https://relay.example.com/), invite this machine — or on the VPS:
dialhome invite gerdr.example.com

# on this machine: register and set up certificates (DNS-01, Cloudflare as the example)
gerdr remote join https://relay.example.com gerdr.example.com <invite> \
  --dns cloudflare --env CLOUDFLARE_DNS_API_TOKEN=…
```

It prints the DNS records to add (an A record to the relay, a CAA record), writes `~/.gerdr/remote/remote.json`, and
takes effect after restarting Gerdr (the macOS app reads it too). Then:

- **pair** — Settings → Remote access → **Local network (App QR)** → **Add a device** (or `gerdr remote pair`), scan it with your phone. Codes
  last 5 minutes and work once.
- **passkey** — in Gerdr on the phone, Settings → Remote access → add a passkey. Paired devices re-verify after 24
  hours without one.
- **revoke** — *Kick* in Settings, or `gerdr remote devices` / `gerdr remote revoke <id|all>` (`all` clears passkeys
  too). Milder: `gerdr remote reverify <id>` keeps the device but makes it re-verify on its next request.
- `gerdr remote status` shows the relay connection and certificate expiry.

Everything can also come from the environment (overrides `remote.json`): `GERDR_RELAY_URL`, `GERDR_RELAY_HOST`,
`GERDR_ACME_DNS`, `GERDR_<DNS credential>` (e.g. `GERDR_CLOUDFLARE_DNS_API_TOKEN`), `GERDR_ACME_EMAIL`, or your own
certificate via `GERDR_TLS_CERT` / `GERDR_TLS_KEY`; `GERDR_DEVICE_TTL_DAYS` (default 90, 0 = never expire),
`GERDR_REAUTH_HOURS` (default 24, 0 = never).

## direct access (Tailscale, frp, a port forward) instead of the relay

No relay: Gerdr serves its LAN port (7878) with your domain's certificate, under the same pairing-code / passkey
rules. How the phone reaches this Mac is your own network; Gerdr doesn't care which one. A certificate is still
needed (passkeys only work over HTTPS); DNS-01 gets one without this Mac being reachable from the internet.

**With Tailscale and no domain** (the least to set up):

1. Install Tailscale on the Mac and the phone, sign both into the same tailnet. In the Tailscale admin console's
   [DNS page](https://login.tailscale.com/admin/dns), turn on *HTTPS Certificates* (MagicDNS too, it's on by default).
2. Settings → Remote access → **Browser access (custom domain)** → *Set up* → *Tailscale (no domain)* → Connect (or `gerdr remote direct --tailscale`). Gerdr uses
   this Mac's tailnet name and gets its certificate from Tailscale, which renews it.
3. On the phone, with Tailscale on, open `https://<machine>.<tailnet>.ts.net:7878` and pair as usual.

The name appears in public Certificate Transparency logs, as every Tailscale HTTPS name does. To move to a domain of
your own later, remove remote access and connect again (passkeys are bound to the name).

**With Tailscale and your own domain** (nothing open to the internet at all):

1. Install Tailscale on the Mac and the phone, sign both into the same tailnet.
2. Settings → Remote access → **Browser access (custom domain)** → *Set up* → *Direct access*: enter the domain, leave *Port in the address* empty, connect. Then
   pick the DNS provider under *Certificate* (or `gerdr remote direct gerdr.example.com --dns cloudflare --env
   CLOUDFLARE_DNS_API_TOKEN=…`).
3. Add an A record: `gerdr.example.com → <this Mac's Tailscale address, 100.x.y.z>` (shown on the settings page and
   in `gerdr remote status`).
4. On the phone, with Tailscale on, open `https://gerdr.example.com:7878` and pair as usual.

Why that works without any proxy: the name itself points at the tailnet address, and Tailscale on the phone is a
system VPN, so the browser and the app both get to the Mac. With Tailscale off, the name leads nowhere; the Android
app still connects at home over the LAN, the browser doesn't. The port is in the address because macOS won't let
Gerdr take 443 on a specific address.

**With frp or a router's port forward** (facing the internet on 443):

1. Settings → Remote access → **Browser access (custom domain)** → *Set up* → *Direct access*: the domain, *Port in the address* `443` (or `gerdr remote direct
   gerdr.example.com --url-port 443 …`).
2. The A record points at the frps machine (or your public IP). The address is `https://gerdr.example.com`.
3. frpc (frps with `vhostHTTPSPort = 443`):

   ```toml
   [[proxies]]
   name = "gerdr"
   type = "https"                          # passes TLS through untouched; never the https2http plugin
   customDomains = ["gerdr.example.com"]
   localIP = "127.0.0.1"
   localPort = 7878
   transport.proxyProtocolVersion = "v2"   # optional: lets Gerdr see the real client IP for its rate limits
   ```

Things to know: macOS may ask once to allow incoming connections for Gerdr (allow it, or nothing gets in, with no
error). With a port in the address, the Android app can't use passkeys in-app (Android checks the app on 443 only);
signing in goes through the browser approval instead, or approve the code on the Mac under Settings → Remote access →
*Approve app sign-in*.

The [Android app](../dev/ANDROID.md) wraps the same UI and adds what a browser can't: direct LAN connection when
you're home (same origin, same TLS), passkeys inside the app, and background notifications. The
[iOS app](../dev/IOS.md) does the same minus background notifications (LAN direct-connect needs iOS 17+).

To give an agent a file from the phone (an archive, an e-book, a PDF…), share it to Gerdr from any app, or pick Gerdr
under "Open with". Choose the conversation; the file is uploaded to the computer and put in its input box, for you to
say what to do with it and send. The iOS app does the same with files, but takes no links or text.

The Android app tells you when an agent waits for you, finishes or fails, with the app closed and the phone locked too;
the switch is in the app under Settings → Notifications.

## Gerdr Connect

No domain and no relay: sign this computer in under Settings → Remote access → **Gerdr Connect** (or `gerdr connect login`), then in either app open *Add server* → **Connect with Gerdr Connect**, sign in with the same Google account, pick the computer, and enter the 8-digit code from **Show a pairing code** (an older App only takes 6 digits: click *Use a 6-digit code* under the code). The phone then reaches it from anywhere, directly when the networks allow and through a relay that only sees ciphertext otherwise; at home it still connects over the LAN.

When a direct path fails, a public relay is used. To use your own instead of depending on it, click *Add your own route* in **Forwarding route** under Gerdr Connect on the computer (not the phone) and enter either a Cloudflare TURN key (Cloudflare dashboard → Realtime → TURN Server) or, under *Other TURN service*, the address, user name and password of a hosted one or of a TURN server you run. Or on the command line, with the secret on stdin: `gerdr connect relay cloudflare <key-id> < token.txt`, `gerdr connect relay turn <host:port> <user> < password.txt`. It is tested before it is saved. From then on it stands beside the public one: the phone measures both when it connects and uses the faster, and its connection label shows which. Turn its switch off to stop using it; the key you entered is kept. Its traffic is billed to you.

## Controlling other computers from this one

Gerdr on this computer can show and drive the sessions of Gerdr on your other computers (a Mac mini, a server), in
the same workspaces. The other computers need no remote access, no domain and no certificate setup: only being on the
same local network as this one, or on the same tailnet. A computer that also has remote access is reached through
it when you're elsewhere, by itself. One with neither can join a dialhome relay without a domain: on it, Settings →
Remote access → **Other computers** → **Let another computer control this one** → **Join a relay**, or
`gerdr host relay <relay-url> <name> <invite>`; invites made after that carry the relay.

1. On the computer to be controlled: Settings → Remote access → **Other computers** → **Let another computer control this one** → Copy
   (or `gerdr host invite`). The invite works once, for 5 minutes.
2. On this one: Settings → Remote access → **Other computers** → **Add a computer**. On the same local network that computer
   shows up under **Nearby computers**: type the code it shows and Connect (or `gerdr host nearby`, then
   `gerdr host add <name> --code <code>`). Otherwise paste the whole invite into the box and Connect (or
   `gerdr host add '<invite>'`).

Not on one network and no relay to look after: **Gerdr Connect**. Sign both computers in with the same Google
account (Settings → Remote access → Gerdr Connect, or `gerdr connect login`). On the one to be controlled, **Show a
pairing code** (`gerdr connect code`); on this one, Connect to it in the account's device list and type the 8 digits
(`gerdr connect pair <name> <code>`). The two then talk directly through NAT hole punching, or through a relay that only
sees ciphertext. Being on one account doesn't let a computer in: each new device pairs once, so a taken Google account
or Connect server still can't get into your computers. Design: [docs/dev/CONNECT.md](../dev/CONNECT.md).

That computer then shows in the device list of the first one as "Gerdr · <this computer>"; remove it there to cut the
link. Anything that can read this computer's files (its agents included) can run commands on the computers it
controls; they can't control this one back. Design: [docs/dev/MULTIHOST.md](../dev/MULTIHOST.md).
