package io.github.zbysir.gerdr

import android.content.Context
import android.net.Uri
import org.json.JSONArray

/**
 * 「连的是哪台 gerdr」—— 填的是它远程访问的那个地址（设置 → 远程访问里的 https://…）。
 * App 不带任何人的域名（每个用户连自己机器上的那台），所以第一次打开要人自己填。
 */
object Server {
    private const val PREFS = "server"
    private const val KEY = "origin"
    private const val RECENT = "recent"

    /**
     * 把人填的东西解析成一个 URL。认两种：光秃秃的地址（`gerdr.example.com`、带不带 https 都行），
     * 和配对链接（`https://host/?pair=CODE`，设置页二维码 / `gerdr remote pair` 打出来的）——
     * 后者原样拿去加载一次，服务端（remoteGuard 的 enterPair）会把 `?pair=` 换成 cookie 再把
     * 地址洗干净，App 这边什么都不用做。
     */
    fun parse(input: String): Uri? {
        var s = input.trim()
        if (s.isEmpty()) return null
        if (!s.contains("://")) s = "https://$s"
        val u = Uri.parse(s)
        if (u.scheme != "https" && u.scheme != "http") return null
        if (u.host.isNullOrEmpty() || u.userInfo != null) return null
        return u
    }

    /** `scheme://host[:port]`，默认端口不写 —— 桥的 origin 白名单就是按这个格式比的 */
    fun origin(u: Uri): String {
        val port = if (u.port != -1) ":${u.port}" else ""
        return "${u.scheme}://${u.host}$port"
    }

    fun isPortFrame(origin: String?, target: Uri): Boolean {
        if (origin == null || target.scheme != "https" || target.userInfo != null) return false
        val parent = Uri.parse(origin)
        if (parent.scheme != "https" || target.port != parent.port) return false
        val host = target.host ?: return false
        val label = host.substringBefore('.')
        if (host != "$label.${parent.host}") return false
        val port = label.toIntOrNull() ?: return false
        return port in 1024..65535 && port.toString() == label
    }

    fun load(ctx: Context): Uri? =
        ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(KEY, null)?.let(Uri::parse)

    /** Include the active address from versions that only saved a single server. */
    fun recent(ctx: Context): List<String> {
        val prefs = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val saved = runCatching { JSONArray(prefs.getString(RECENT, "[]")) }.getOrNull()
        return buildList {
            prefs.getString(KEY, null)?.let { add(it) }
            if (saved != null) {
                for (i in 0 until saved.length()) add(saved.getString(i))
            }
        }.distinct()
    }

    fun save(ctx: Context, origin: String) {
        val recent = listOf(origin) + recent(ctx).filterNot { it == origin }
        ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
            .putString(KEY, origin).putString(RECENT, JSONArray(recent).toString()).apply()
    }

    /**
     * 本机 / 局域网地址。只有调试时会填这种（debug 包连 `make dev` 起的实例，`adb reverse` 之后
     * 填 `http://localhost:…`，或者直接填局域网 IP）—— 正式用法永远是远程访问那个域名，局域网直连
     * 由 LanRoute 在底下换路、**不换 origin**，页面不会跑到 IP 上去。
     *
     * 导航锁里放行这些地址，别的一律交给系统浏览器 —— 不然点一下 agent 输出里的链接，整个 App
     * 就被换成了别人的网页，返回键还回不来。LanRoute 也拿它判断「这个候选是不是局域网地址」。
     */
    fun isLocalHost(host: String?): Boolean {
        if (host.isNullOrEmpty()) return false
        if (host == "localhost" || host.endsWith(".local")) return true
        val p = host.split('.').mapNotNull { it.toIntOrNull() }
        if (p.size != 4) return false
        return p[0] == 10 ||
            (p[0] == 172 && p[1] in 16..31) ||
            (p[0] == 192 && p[1] == 168) ||
            isTailnet(host)
    }

    /**
     * A tailnet address (Tailscale's 100.64/10): the Mac's LAN port also answers there, reached through the phone's
     * VPN from anywhere. LanRoute must not pin these to Wi-Fi: a socket bound to the Wi-Fi network skips the VPN.
     */
    fun isTailnet(host: String?): Boolean {
        val p = host?.split('.')?.mapNotNull { it.toIntOrNull() } ?: return false
        return p.size == 4 && p[0] == 100 && p[1] in 64..127
    }

    /**
     * A global IPv6 address (2000::/3): the Mac's LAN port also answers there from anywhere with IPv6, when its
     * router lets inbound IPv6 through. Like a tailnet address, LanRoute leaves it on the default network: out of
     * the house that is cellular, and pinning to some café's Wi-Fi (often IPv4 only) would make it unreachable.
     * Not in isLocalHost: that one is also the navigation lock, and a public address isn't a local page.
     */
    fun isGlobalV6(host: String?): Boolean {
        val h = host?.trim('[', ']') ?: return false
        if (!h.contains(':') || !h.all { it.isLetterOrDigit() || it == ':' || it == '.' }) return false
        val a = try { java.net.InetAddress.getByName(h) } catch (_: Exception) { return false }
        return a is java.net.Inet6Address && (a.address[0].toInt() and 0xE0) == 0x20
    }
}
