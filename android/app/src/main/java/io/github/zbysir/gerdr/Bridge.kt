package io.github.zbysir.gerdr

import android.os.Handler
import android.os.Looper
import android.view.HapticFeedbackConstants
import android.webkit.WebView
import androidx.webkit.JavaScriptReplyProxy
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import org.json.JSONObject

/**
 * 网页 ↔ 壳 的那条线。网页那一半在 gerdr 的 `ui/src/lib/android.ts`，消息格式两边要对得上
 * （表在 docs/dev/ANDROID.md）。对象名是 `gerdrAndroid`，不叫 `gerdrNative`：后者是桌面 App
 * （Electron 的 preload）挂的，消息形状不一样（那边是对象 + `type`，这边是 JSON 字符串 + `t`），
 * 用同一个名字的话界面那边分不清是哪个壳。
 *
 * **只对服务器那个 origin 开**（`addWebMessageListener` 的白名单），不用
 * `addJavascriptInterface` —— 后者对 WebView 里所有 frame、所有 origin 都可见，而这个页面里
 * 渲染着 agent 的输出（不可信文本）。也只认主 frame 发来的。桥上只放无害的口：报平台、
 * 全屏、配色、开外部链接、返回键、音量键 —— 不放读文件、发任意 Intent 这类。
 */
class Bridge(private val act: MainActivity, web: WebView, private val origin: String) {
    /** 页面发过 hello 才有；换页 / 重载时作废（`reset`），等新页面再来一次 hello */
    private var page: JavaScriptReplyProxy? = null
    private var backCb: ((Boolean) -> Unit)? = null
    private var focusReady = false
    /** The page asks where shared files go (hello `share`); one from before that can't take them */
    private var takesShare = false
    /**
     * 点通知进来要打开的会话。页面还没 hello（冷启动、或者正在重载）时先记着，hello 之后补发 ——
     * 直接丢掉的话表现是「点了通知，App 开了，停在上次那个会话」。
     */
    private var pendingFocus: String? = null
    private val main = Handler(Looper.getMainLooper())

    /** Add-ons' sockets and requests made from the phone (NativeNet); its answers come off OkHttp's threads */
    private val net = NativeNet { m -> main.post { send(m) } }

    val ready get() = page != null

    init {
        if (WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
            WebViewCompat.addWebMessageListener(web, "gerdrAndroid", setOf(origin)) { _, msg, _, isMain, reply ->
                val data = msg.data
                if (isMain && data != null) onMessage(data, reply)
            }
        }
    }

    /** Something in the page is playing sound: the volume keys are left alone (MainActivity.dispatchKeyEvent) */
    var mediaPlaying = false
        private set

    /**
     * Whether the page has something for ↑ / ↓ right now (keyboard up, a dropdown open, a question waiting: android.ts
     * syncArrows); otherwise the volume keys stay volume keys. null = the page never said (a page from before this
     * message): keep the old always-on behaviour rather than never mapping them.
     */
    var arrows: Boolean? = null
        private set

    fun reset() {
        page = null
        focusReady = false
        takesShare = false
        net.closeAll()
        mediaPlaying = false
        arrows = null
        imeLift = false
        act.setCall(false) // the page that held a call is gone
        backCb?.invoke(false)
        backCb = null
    }

    private fun onMessage(raw: String, reply: JavaScriptReplyProxy) {
        val m = try { JSONObject(raw) } catch (_: Exception) { return }
        when (m.optString("t")) {
            "hello" -> {
                page = reply
                imeLift = m.optBoolean("ime")
                // Pairing also says hello, but only the app UI can open a conversation.
                focusReady = imeLift
                takesShare = m.optBoolean("share")
                act.hideLoading()
                // webauthn：WebView 自己能不能做 passkey（MainActivity.webAuthn）。能的话页面直接用
                // navigator.credentials；不能才发 login 走 device flow（Login.kt）
                send(
                    JSONObject().put("t", "hello").put("platform", "android")
                        .put("version", BuildInfo.version(act)).put("webauthn", act.webAuthn).put("scan", true)
                        .put("copyImage", true).put("update", true).put("keyboard", true)
                        // windows: "open in new window" on a project (MainActivity.newWindow)
                        .put("windows", true)
                        // appKey: keep and re-verify this device with a fingerprint (AppKey.kt), also where the
                        // WebView can do passkeys: a phone paired with a code stays without having to add a passkey,
                        // the same flow as iOS. The pairing page offers it when the server says this device has one
                        .put("appKey", AppKey.available(act))
                        // net: add-ons' g.socket / g.fetch go from the phone straight to the service (NativeNet)
                        .put("net", true)
                        // keepConnected: Labs "stay connected in the background" (MainActivity.setKeepConnected)
                        .put("keepConnected", true)
                        // call: a live voice call keeps going in the background / locked (CallService, MainActivity.setCall)
                        .put("call", true)
                        // log: the App's own log, for the page to send to the computer (Log.packed)
                        .put("log", true),
                )
                keyboard(act.hardKeyboard()) // whether menus show their shortcut keys (ui lib/hwKeyboard.ts)
                route() // 顶栏那个「直连 / 中继」标签的初值
                pendingFocus?.let { focus(it) }
                share()
            }
            // The page is done with shared files: attached to a conversation, or not wanted
            "share" -> act.shareDone(m.optJSONArray("done"))
            "back" -> {
                val cb = backCb ?: return
                backCb = null
                cb(m.optBoolean("handled"))
            }
            "fullscreen" -> {
                act.setFullscreen(m.optBoolean("on"))
                send(JSONObject().put("t", "fullscreen").put("on", m.optBoolean("on")))
            }
            // Long-press menu's "copy image" (ui AppContextMenu): base64 `data` + `mime`, answered with `ok` / `error`
            "copyImage" -> act.copyImage(m.optString("data"), m.optString("mime", "image/png")) { err ->
                val r = JSONObject().put("t", "copyImage").put("ok", err == null)
                if (err != null) r.put("error", err)
                send(r)
            }
            // Self-update (AppUpdate.kt): answered with the state as `update`, and again on every change
            "update" -> when (m.optString("op")) {
                "check" -> AppUpdate.check(act)
                "install" -> AppUpdate.install(act)
                else -> send(AppUpdate.state(act))
            }
            "log" -> Log.packed { data, err ->
                val r = JSONObject().put("t", "log").put("version", BuildInfo.version(act))
                if (data != null) r.put("data", data) else r.put("error", err)
                main.post { send(r) }
            }
            // Labs: keep the page running and connected in the background (MainActivity.setKeepConnected)
            "keepConnected" -> act.setKeepConnected(m.optBoolean("on"))
            "theme" -> {
                act.applyTheme(m.optString("bg"), m.optBoolean("light"))
                // The app UI also sends its theme on older servers that predate IME support.
                focusReady = true
                pendingFocus?.let { focus(it) }
            }
            "open" -> act.openExternal(m.optString("url"))
            // More windows, one project each (WindowActivity); `space` names this window's project for the recents list
            "newWindow" -> act.newWindow(m.optString("space"))
            "space" -> act.setSpace(m.optString("name"))
            "setup" -> act.showSetup()
            // Pair page's scan button; the answer comes back as `scan` (scanResult)
            "scan" -> act.scanPair()
            "login" -> act.startLogin(m.optBoolean("reauth"))
            "appkey" -> act.verifyWithAppKey()
            // The page says the device just proved presence (a pairing code) and has no App key yet: make one now,
            // so re-verifying is a fingerprint instead of the browser (the server checks it's fresh)
            "enroll" -> act.enrollNow()
            "loginCancel" -> act.cancelLogin()
            // 局域网直连口的候选（`https://192.168.x.x:7878`），换路由壳做，不换 origin（LanRoute）
            // pinned + relay: a server without a domain (Pinned.kt): its peer port's addresses, checked against the
            // pinned certificate, and the relay to fall back on
            "lan" -> {
                val a = m.optJSONArray("origins")
                val origins = if (a == null) emptyList() else (0 until a.length()).map { a.optString(it) }
                // A page that doesn't say `pinned` (an older Gerdr UI on that computer) says nothing about the relay
                // either: keep the one saved from the pairing link. Taking its silence for "no relay" erased it, and
                // away from home the App was left with direct addresses only (measured: stuck on a LAN address the
                // office network accepted and never answered)
                val relay = if (m.optBoolean("pinned")) m.optString("relay").ifEmpty { null } else Pinned.forOrigin(origin)?.relay
                LanRoute.setCandidates(origin, origins, relay)
            }
            // A video / audio in the page started or stopped playing (android.ts syncMedia)
            "media" -> mediaPlaying = m.optBoolean("playing")
            // A press the page acts on (hold to talk) felt like the system's own long press: navigator.vibrate is
            // a buzz of a set length, which a phone's linear motor barely shows at 10ms and doesn't feel native
            "haptic" -> act.window.decorView.performHapticFeedback(HapticFeedbackConstants.LONG_PRESS)
            "arrows" -> arrows = m.optBoolean("on")
            "showKeyboard" -> act.showKeyboard()
            // A live voice call started / ended in the page (android.ts beginCall): `on`, `title` for the notification
            "call" -> act.setCall(m.optBoolean("on"), m.optString("title"))
            "volkeys" -> {
                if (m.optString("op") == "set") act.setVolumeKeys(m.optBoolean("on"))
                send(JSONObject().put("t", "volkeys").put("on", act.volumeKeys()))
            }
            // An add-on's WebSocket / HTTP request, made here instead of through the computer (NativeNet, ui lib/appnet.ts)
            "ws" -> when (m.optString("op")) {
                "open" -> net.open(m)
                "send" -> net.send(m)
                "close" -> net.close(m)
            }
            "http" -> net.fetch(m)
            "notify" -> {
                val op = m.optString("op")
                if (op == "get") send(act.notifyState()) else act.notifyOp(op, m.optBoolean("on"))
            }
        }
    }

    /** 打开某个会话（点了后台通知进来的）。页面还没接上就等 hello 再发 */
    fun focus(session: String) {
        if (page == null || !focusReady) {
            pendingFocus = session
            return
        }
        pendingFocus = null
        send(JSONObject().put("t", "focus").put("session", session))
    }

    /**
     * Whether a hardware keyboard is attached (MainActivity.hardKeyboard): sent on hello and whenever one is plugged in
     * or out. The page shows shortcut keys in its menus only with one (ui lib/hwKeyboard.ts); it can't tell by itself.
     */
    fun keyboard(hard: Boolean) = send(JSONObject().put("t", "keyboard").put("hard", hard))

    /**
     * The page moves its chat along with the sliding keyboard itself (its hello says `ime`; ui lib/imeLift.ts), so the
     * shell resizes the WebView only once per slide (MainActivity.onCreate).
     */
    @Volatile var imeLift = false

    /**
     * The soft keyboard mid-slide: its height now (`h`) and how much of it the WebView's padding holds (`pad`), CSS px.
     * The page lifts by `h - pad`, taking a new `pad` only at its next resize so the switch lands in one frame.
     */
    fun ime(h: Float, pad: Float) = send(JSONObject().put("t", "ime").put("h", h).put("pad", pad))

    /** The call notification's hang-up button (CallService): the page hangs up, then sends `call` off */
    fun callHangUp() = send(JSONObject().put("t", "call").put("op", "hangup"))

    /**
     * Files other apps shared (SharedFiles), all that still wait. Before the app UI's hello (starting, or the pairing
     * page) nothing is sent: hello calls this again.
     */
    fun share() {
        if (!focusReady) return
        val m = act.shareMessage() ?: return
        if (takesShare) return send(m)
        android.widget.Toast.makeText(
            act, L("电脑上的 Gerdr 版本太旧，收不了分享的文件，更新后再试", "Gerdr on your computer is too old to take shared files; update it and try again"),
            android.widget.Toast.LENGTH_LONG,
        ).show()
    }

    /** Self-update state (AppUpdate.state), on every change */
    fun update(m: JSONObject) = send(m)

    /** 音量键（MainActivity.dispatchKeyEvent）：`dir` 是 up / down，`repeat` 是按住不放的连发 */
    fun key(dir: String, repeat: Boolean) = send(JSONObject().put("t", "key").put("k", dir).put("repeat", repeat))

    /** 「直连 / 中继」变了（LanRoute.listeners，已经节流过） */
    fun route() = send(LanRoute.snapshot(origin))

    /** 后台通知那一块的状态（开没开 / 有没有通知权限 / 是否免电池优化），设置页照它画 */
    fun notifyState(m: JSONObject) = send(m)

    /** 登录流程的进展：`done` / `error`（带 `msg`）/ `cancel` */
    /** Answer to the pairing page's "verify with fingerprint" (MainActivity.verifyWithAppKey): done / cancel / error */
    fun appKeyState(state: String, msg: String? = null) {
        val m = JSONObject().put("t", "appkey").put("state", state)
        if (msg != null) m.put("msg", msg)
        send(m)
    }

    fun loginState(state: String, msg: String? = null) {
        val m = JSONObject().put("t", "login").put("state", state)
        if (msg != null) m.put("msg", msg)
        send(m)
    }

    /** Result of a pair-page scan: the pairing code, or an error to show (`code` / `error`) */
    fun scanResult(code: String?, error: String?) {
        val m = JSONObject().put("t", "scan")
        if (code != null) m.put("code", code)
        if (error != null) m.put("error", error)
        send(m)
    }

    /**
     * 返回键先问页面：开着面板 / 查看器就由页面收掉（和 Esc 同一套「谁在上面先关谁」）。
     * 页面没回音（卡住了、或者是个没接桥的旧版服务端）时 400ms 后按「没处理」走，
     * 不能让返回键变成「按了没反应」。
     */
    fun askBack(cb: (Boolean) -> Unit) {
        if (page == null) return cb(false)
        backCb?.invoke(false)
        backCb = cb
        send(JSONObject().put("t", "back"))
        main.postDelayed({
            if (backCb === cb) {
                backCb = null
                cb(false)
            }
        }, 400)
    }

    private fun send(m: JSONObject) {
        try {
            page?.postMessage(m.toString())
        } catch (_: Exception) {
            page = null // 页面已经没了
        }
    }
}
