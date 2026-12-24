package io.github.zbysir.gerdr

import org.json.JSONObject
import java.io.IOException
import java.net.HttpURLConnection

/**
 * passkey 登录 / 到期重验的**退路**：WebView 自己做不了 WebAuthn 时（系统 WebView 太旧、不支持
 * `WEB_AUTHENTICATION`，见 MainActivity.showWeb）才走这条 device flow（服务端
 * `/api/remote/cli/…`，设计见 docs/dev/ANDROID.md）。
 *
 * passkey 在**浏览器**里刷：App 发起拿到一个显示码 → 浏览器打开批准页、人手输码、刷 passkey
 * → App 轮询领走令牌。这里只管 HTTP，全是阻塞调用，调用方放后台线程。
 *
 * 三条别破：
 * 1. 码**不许拼进批准页的 URL**（`/?cli` 只翻页，点开就填好的链接正是钓鱼要的）。
 * 2. 重验带的是 `Cookie: gerdr_dev=…` 头，**不是 Bearer** —— gerdr 远程那条路只认设备 cookie
 *    （Bearer 在 gerdr 里是本机令牌的路子，远程一律不认，docs/dev/REMOTE.md「两条路两套凭据」）。
 *    HttpURLConnection 没装 CookieHandler，cookie 只在这里手动带，不会自动跟着跑。
 * 3. POST 一律带 `X-Gerdr: 1`：服务端的 CSRF 门（跨站页面发不出自定义头），少了直接 403。
 */
class Login(private val origin: String, private val ua: String) {
    class Start(val id: String, val poll: String, val code: String, val url: String)

    sealed class Poll {
        object Pending : Poll()
        object Denied : Poll()
        /** [token] 只有新设备那种才有；重验那种当场续上，凭据还是原来那份 */
        class Approved(val token: String?, val label: String) : Poll()
    }

    open class Failure(msg: String) : Exception(msg)

    /** 连不上（不是服务端说「不行」）。轮询时遇到它要接着等，不能当失败：手机切网、锁屏一下都会撞上 */
    class Offline(msg: String) : Failure(msg)

    /** [cookie] 非空 = 给这台设备重验（带着它现有的设备凭据）；空 = 要一台新设备 */
    fun start(cookie: String?): Start {
        val (status, b) = post("/api/remote/cli/start", JSONObject(), cookie)
        when {
            status == 409 && b.optString("reason") == "nopasskey" ->
                throw Failure(L("这台 Gerdr 还没注册 passkey，只能用配对码", "This Gerdr has no passkey yet; use a pairing code"))
            status == 404 -> throw Failure(L("这台 Gerdr 太旧了，不认 passkey 批准，先更新它", "This Gerdr is too old to be approved with a passkey; update it first"))
            status != 200 -> throw Failure(b.optString("error").ifEmpty { L("发起失败（HTTP $status）", "Couldn't start (HTTP $status)") })
        }
        return Start(b.getString("id"), b.getString("poll"), b.getString("code"), b.getString("url"))
    }

    fun poll(s: Start): Poll {
        val (status, b) = post("/api/remote/cli/poll", JSONObject().put("id", s.id).put("poll", s.poll), null)
        if (status != 200) throw Failure(b.optString("error").ifEmpty { L("码过期了，再来一次", "The code has expired; try again") })
        return when (b.optString("state")) {
            "approved" -> Poll.Approved(b.optString("token").ifEmpty { null }, b.optString("label"))
            "denied" -> Poll.Denied
            else -> Poll.Pending
        }
    }

    // ---- App key (AppKey.kt, server appkey.go): every call carries the device cookie; blocking like the rest ----

    /** Register this device's App key; only right after a presence proof (an approval), which is when it's called. */
    fun registerAppKey(pub: ByteArray, cookie: String) {
        val (status, b) = post("/api/remote/appkey/register", JSONObject().put("pub", b64(pub)), cookie)
        if (status != 200) throw Failure(b.optString("error").ifEmpty { "HTTP $status" })
    }

    class Challenge(val nonce: String, val host: String, val deviceId: String)

    fun appKeyChallenge(cookie: String): Challenge {
        val (status, b) = post("/api/remote/appkey/challenge", JSONObject(), cookie)
        if (status != 200 || b.optString("nonce").isEmpty()) throw Failure(b.optString("error").ifEmpty { "HTTP $status" })
        return Challenge(b.getString("nonce"), b.getString("host"), b.getString("deviceId"))
    }

    fun verifyAppKey(nonce: String, sig: ByteArray, cookie: String) {
        val (status, b) = post("/api/remote/appkey/verify", JSONObject().put("nonce", nonce).put("sig", b64(sig)), cookie)
        if (status != 200) throw Failure(b.optString("error").ifEmpty { "HTTP $status" })
    }

    private fun b64(b: ByteArray) = android.util.Base64.encodeToString(b, android.util.Base64.NO_WRAP)

    private fun post(path: String, body: JSONObject, cookie: String?): Pair<Int, JSONObject> {
        // Pinned.open: a pinned server (no domain) goes through LanRoute and trusts only its pinned certificate
        val c = Pinned.open(origin + path)
        try {
            c.requestMethod = "POST"
            c.connectTimeout = 10_000
            c.readTimeout = 15_000
            c.doOutput = true
            c.setRequestProperty("content-type", "application/json")
            c.setRequestProperty("X-Gerdr", "1")
            // 和 WebView 同一个 UA：服务端按它给新设备起名（「Android · App」），批准页上也靠它认人
            c.setRequestProperty("User-Agent", ua)
            if (cookie != null) c.setRequestProperty("Cookie", "$COOKIE=$cookie")
            c.outputStream.use { it.write(body.toString().toByteArray()) }
            val status = c.responseCode
            val text = (if (status < 400) c.inputStream else c.errorStream)?.bufferedReader()?.use { it.readText() } ?: ""
            val json = try { JSONObject(text) } catch (_: Exception) { JSONObject() }
            return status to json
        } catch (e: IOException) {
            throw Offline(L("连不上 $origin：${e.message}", "Can't reach $origin: ${e.message}"))
        } finally {
            c.disconnect()
        }
    }

    companion object {
        /** 和服务端 `auth.CookieName` 一字不差 —— 对不上的表现是「批准了，进去还是配对页」 */
        const val COOKIE = "gerdr_dev"
    }
}
