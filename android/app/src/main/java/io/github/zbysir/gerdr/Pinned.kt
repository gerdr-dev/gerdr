package io.github.zbysir.gerdr

import android.content.Context
import android.net.Uri
import android.net.http.SslCertificate
import android.os.Build
import org.json.JSONArray
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.InetSocketAddress
import java.net.Proxy
import java.net.URL
import java.security.MessageDigest
import java.security.cert.CertificateException
import java.security.cert.X509Certificate
import javax.net.ssl.HttpsURLConnection
import javax.net.ssl.SSLContext
import javax.net.ssl.SSLSocketFactory
import javax.net.ssl.X509TrustManager

/**
 * Pinned servers: a Gerdr computer reached with no domain and no CA certificate, on its peer port
 * (docs/dev/MULTIHOST.md "Phones without a domain"). The pairing link names everything the App needs:
 *
 *   gerdr://<addr>/?pair=<code>&fp=<fingerprint>&host=<name>&also=<addr>…&relay=<host:port>&name=<computer>&connect=<device>
 *
 * connect=: the computer's Gerdr Connect device, when the link came from pairing through Connect (GConnect.kt): then
 * LanRoute can reach it through Connect where no direct address answers, and a link may carry no address at all.
 *
 * The page's origin is `https://<host>/`, a name that never resolves (`….gerdr.invalid`) or the relay's name for this
 * computer. It is a name and not an IP so that cookies and storage stay with one origin whichever way the phone gets
 * there; LanRoute decides where a connection to it actually goes (a direct address, else the relay).
 *
 * The certificate is self-signed, so trust is the fingerprint from the link and nothing else: the WebView's TLS error
 * for this host is accepted only when the leaf's fingerprint equals the pin (MainActivity.onReceivedSslError), LanRoute
 * only routes to a direct address whose handshake shows the pinned leaf, and the App's own requests (App key,
 * notices) trust only that leaf ([sslFactory]). The link comes from a person at the computer (a pairing code), the
 * same trust a console's invite gets.
 *
 * Passkeys don't work here (no real domain, no assetlinks to match); the App key (a fingerprint, AppKey.kt) is what
 * keeps the device signed in.
 */
object Pinned {
    private const val PREFS = "pinned"

    /**
     * [direct]: the peer port's addresses (`host:port`, IPv6 in brackets), probed against [fp]; [relay]: `host:port`
     * to fall back on, null when the computer joined no relay; [connect]: its Gerdr Connect device id, or null.
     */
    data class Pin(val fp: String, val direct: List<String>, val relay: String?, val name: String, val connect: String? = null)

    /** What a pairing link turns into: the server to save and the address to open first (`https://<host>/?pair=…`). */
    class Link(val origin: String, val start: Uri, val pin: Pin)

    /** Every saved pin by host, for the proxy's threads (which have no Context). Loaded by [init]. */
    @Volatile private var byHost: Map<String, Pin> = emptyMap()
    private var prefs: android.content.SharedPreferences? = null

    fun init(ctx: Context) {
        if (prefs != null) return
        val p = ctx.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        prefs = p
        byHost = p.all.mapNotNull { (origin, v) ->
            val pin = (v as? String)?.let(::decode) ?: return@mapNotNull null
            Uri.parse(origin).host?.lowercase()?.let { it to pin }
        }.toMap()
        // A computer paired through Gerdr Connect is reached through the Go node: start it with the first thing that
        // reads the pins (a window, or NoticeService in a process no window started)
        if (byHost.values.any { it.connect != null }) GConnect.node(ctx)
    }

    /** Also for a port subdomain of a pinned host (see [base]): same computer, same certificate */
    fun forHost(host: String?): Pin? = base(host)?.let { byHost[it] }

    /**
     * The pinned host a name belongs to: itself, or `8765.<host>`, where the computer shows its local port 8765 in a
     * frame (internal/portproxy). Null = not pinned. The server only offers such frames to an App whose User-Agent
     * says it knows them (MainActivity, "GerdrPortFrames/").
     */
    fun base(host: String?): String? {
        val h = host?.lowercase() ?: return null
        if (h in byHost) return h
        val label = h.substringBefore('.')
        val port = label.toIntOrNull() ?: return null
        if (port !in 1024..65535 || port.toString() != label) return null
        return h.substringAfter('.').takeIf { it in byHost }
    }

    fun forOrigin(origin: String?): Pin? = origin?.let { forHost(Uri.parse(it).host) }

    fun save(ctx: Context, origin: String, pin: Pin) {
        init(ctx)
        prefs?.edit()?.putString(origin, encode(pin))?.apply()
        Uri.parse(origin).host?.lowercase()?.let { byHost = byHost + (it to pin) }
        if (pin.connect != null) GConnect.node(ctx)
    }

    /**
     * The page reported this computer's addresses now (bridge `lan`, `GET /api/remote/lan` on the peer port): keep
     * them for the next start, before the page can say. An empty relay from the page means it has none any more.
     */
    fun update(origin: String, direct: List<String>, relay: String?) {
        val host = Uri.parse(origin).host?.lowercase() ?: return
        val old = byHost[host] ?: return
        val pin = old.copy(direct = direct, relay = relay?.takeIf(::validAddr))
        if (pin == old) return
        prefs?.edit()?.putString(origin, encode(pin))?.apply()
        byHost = byHost + (host to pin)
    }

    private fun encode(p: Pin) = JSONObject().put("fp", p.fp).put("direct", JSONArray(p.direct))
        .put("relay", p.relay ?: "").put("name", p.name).put("connect", p.connect ?: "").toString()

    private fun decode(s: String): Pin? = runCatching {
        val o = JSONObject(s)
        val d = o.optJSONArray("direct") ?: JSONArray()
        Pin(o.getString("fp"), (0 until d.length()).map { d.getString(it) },
            o.optString("relay").ifEmpty { null }, o.optString("name"), o.optString("connect").ifEmpty { null })
    }.getOrNull()

    /**
     * Read a pairing link for a pinned server. Null for anything else, including a console's invite (`peer=` instead
     * of `pair=`): that one is for another Gerdr and makes a peer device, not a phone.
     */
    fun parseLink(raw: String): Link? {
        val u = runCatching { Uri.parse(raw.trim()) }.getOrNull() ?: return null
        if (u.scheme != "gerdr") return null
        val code = u.getQueryParameter("pair")?.takeIf { it.isNotEmpty() } ?: return null
        val fp = u.getQueryParameter("fp")?.lowercase()?.takeIf { FP.matches(it) } ?: return null
        val host = u.getQueryParameter("host")?.lowercase()?.takeIf { HOST.matches(it) } ?: return null
        val first = u.encodedAuthority?.let(Uri::decode)
        val direct = (listOfNotNull(first?.takeIf { it != "-" }) + u.getQueryParameters("also")).filter(::validAddr).distinct()
        val relay = u.getQueryParameter("relay")?.takeIf(::validAddr)
        val connect = u.getQueryParameter("connect")?.lowercase()?.takeIf { DEVICE.matches(it) }
        if (direct.isEmpty() && relay == null && connect == null) return null // nowhere to connect to
        val origin = "https://$host"
        val start = Uri.parse(origin).buildUpon().path("/").appendQueryParameter("pair", code).build()
        return Link(origin, start, Pin(fp, direct, relay, u.getQueryParameter("name").orEmpty(), connect))
    }

    /** base32 (RFC 4648 alphabet) of a SHA-256, no padding: 52 characters */
    private val FP = Regex("[a-z2-7]{52}")
    /** A Gerdr Connect device id (dialhome's connect.newID: base32 of 10 bytes, lower case) */
    private val DEVICE = Regex("[a-z2-7]{16}")
    private val HOST = Regex("[a-z0-9]([a-z0-9-]*[a-z0-9])?(\\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+")

    /** `host:port` or `[v6]:port` */
    fun validAddr(a: String): Boolean = addr(a) != null

    /** `host:port` → an unresolved address (dialled later, on the network LanRoute picks) */
    fun addr(a: String): InetSocketAddress? {
        val i = a.lastIndexOf(':')
        if (i <= 0) return null
        val h = a.substring(0, i).trim('[', ']')
        val p = a.substring(i + 1).toIntOrNull() ?: return null
        if (h.isEmpty() || p !in 1..65535 || !h.all { it.isLetterOrDigit() || it in ".-:" }) return null
        return InetSocketAddress.createUnresolved(h, p)
    }

    /** Same as the server's remote.PeerFingerprint: base32 of SHA-256 over the leaf's DER, lower case, no padding. */
    fun fingerprint(der: ByteArray): String = base32(MessageDigest.getInstance("SHA-256").digest(der))

    /**
     * The leaf a WebView TLS error is about. API 29 hands it over as an X509Certificate; on 28 the only public way to
     * its bytes is the state bundle, which has kept the DER under "x509-certificate" since API 1.
     */
    fun fingerprint(cert: SslCertificate?): String? {
        cert ?: return null
        val der = if (Build.VERSION.SDK_INT >= 29) cert.x509Certificate?.encoded
        else SslCertificate.saveState(cert)?.getByteArray("x509-certificate")
        return der?.let(::fingerprint)
    }

    private fun base32(b: ByteArray): String {
        val alpha = "abcdefghijklmnopqrstuvwxyz234567"
        val out = StringBuilder()
        var buf = 0
        var bits = 0
        for (x in b) {
            buf = (buf shl 8) or (x.toInt() and 0xff)
            bits += 8
            while (bits >= 5) {
                out.append(alpha[(buf shr (bits - 5)) and 31])
                bits -= 5
            }
        }
        if (bits > 0) out.append(alpha[(buf shl (5 - bits)) and 31])
        return out.toString()
    }

    /**
     * Trusts exactly one certificate, the pinned leaf; no CA, no name check (the name is ours, not in the
     * certificate). Expiry doesn't matter either: the pin is the identity, as for consoles.
     */
    fun trustManager(fp: String): X509TrustManager = object : X509TrustManager {
        override fun checkClientTrusted(chain: Array<out X509Certificate>?, authType: String?) =
            throw CertificateException("not a server")

        override fun checkServerTrusted(chain: Array<out X509Certificate>?, authType: String?) {
            val leaf = chain?.firstOrNull() ?: throw CertificateException("no certificate")
            if (fingerprint(leaf.encoded) != fp) throw CertificateException("certificate doesn't match the pinned one")
        }

        override fun getAcceptedIssuers(): Array<X509Certificate> = emptyArray()
    }

    fun sslFactory(fp: String): SSLSocketFactory =
        SSLContext.getInstance("TLS").apply { init(null, arrayOf(trustManager(fp)), null) }.socketFactory

    /**
     * The App's own HTTP to a server (Login: App key, device flow). A pinned server's name doesn't resolve, so the
     * request goes through LanRoute's proxy, which routes it like the WebView's, and trusts only the pinned leaf.
     * Needs [init] first (MainActivity / NoticeService do it in onCreate).
     */
    fun open(url: String): HttpURLConnection {
        val u = URL(url)
        val pin = forHost(u.host) ?: return u.openConnection() as HttpURLConnection
        val c = u.openConnection(proxy()) as HttpsURLConnection
        c.sslSocketFactory = sslFactory(pin.fp)
        c.hostnameVerifier = javax.net.ssl.HostnameVerifier { h, _ -> h.equals(u.host, ignoreCase = true) }
        return c
    }

    /** Same for OkHttp (NoticeService): a client for this origin, or [base] itself when it isn't pinned. */
    fun okhttp(ctx: Context, base: okhttp3.OkHttpClient, origin: String): okhttp3.OkHttpClient {
        init(ctx)
        val host = Uri.parse(origin).host ?: return base
        val pin = forHost(host) ?: return base
        return base.newBuilder()
            .proxy(proxy())
            .sslSocketFactory(sslFactory(pin.fp), trustManager(pin.fp))
            .hostnameVerifier { h, _ -> h.equals(host, ignoreCase = true) }
            .build()
    }

    private fun proxy() = Proxy(Proxy.Type.HTTP, InetSocketAddress("127.0.0.1", LanRoute.proxyPort()))
}
