package io.github.zbysir.gerdr

import android.annotation.SuppressLint
import android.app.Dialog
import android.content.ActivityNotFoundException
import android.content.Intent
import android.content.pm.PackageManager
import android.content.res.Configuration
import android.graphics.Bitmap
import android.graphics.Color
import android.graphics.drawable.ColorDrawable
import android.net.Uri
import android.net.http.SslError
import android.os.Build
import android.os.Bundle
import android.os.Message
import android.os.SystemClock
import android.text.InputType
import android.text.style.ForegroundColorSpan
import android.text.style.RelativeSizeSpan
import android.view.ContextThemeWrapper
import android.view.Gravity
import android.view.KeyEvent
import android.view.View
import android.view.WindowManager
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.view.inputmethod.EditorInfo
import android.webkit.CookieManager
import android.webkit.PermissionRequest
import android.webkit.RenderProcessGoneDetail
import android.webkit.SslErrorHandler
import android.webkit.URLUtil
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.SystemBarStyle
import androidx.activity.addCallback
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.content.ContextCompat
import androidx.core.text.buildSpannedString
import androidx.core.text.inSpans
import androidx.browser.customtabs.CustomTabColorSchemeParams
import androidx.browser.customtabs.CustomTabsIntent
import android.graphics.Typeface
import android.os.Handler
import android.os.Looper
import java.util.concurrent.Executors
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsAnimationCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.webkit.WebSettingsCompat
import androidx.webkit.WebViewFeature
import com.journeyapps.barcodescanner.ScanContract
import com.journeyapps.barcodescanner.ScanOptions

/**
 * 整个壳就这一个 Activity：没填过服务器 → 填地址那一屏；填过 → 一个 WebView 加载那台
 * gerdr（远程访问那个地址）。界面全在网页里（为什么见 docs/dev/ANDROID.md），这里只做网页做不到的事。
 */
/**
 * The App's window. The launcher, notifications and the widget open this one (singleTask: one main window); more
 * windows on one project each are [WindowActivity], a task of their own in the recents list.
 */
open class MainActivity : ComponentActivity() {
    private lateinit var root: FrameLayout
    private val bars by lazy { WindowInsetsControllerCompat(window, root) }

    // The soft keyboard's slide (onCreate): sliding, its height in px where the slide started / now / will end, and how
    // much of it the root's bottom padding holds right now
    private var imeSliding = false
    private var imeFrom = 0
    private var imeNow = 0
    private var imeEnd = 0
    private var imePad = 0
    private var imeNav = 0 // the navigation bar's height, which the padding always holds

    /**
     * Tell the page the keyboard's height now and how much of it the padding holds, in CSS px, both counted above the
     * navigation bar. The page lifts its chat by the difference.
     */
    private fun sendIme() {
        val d = resources.displayMetrics.density
        bridge?.ime((imeNow - imeNav).coerceAtLeast(0) / d, (imePad - imeNav).coerceAtLeast(0) / d)
    }

    private var web: WebView? = null
    private var bridge: Bridge? = null
    /** 当前连的那台的 origin（`scheme://host[:port]`） */
    private var origin: String? = null
    /** WebView 的 UA（带 GerdrApp 那一截）。登录那几个请求也用它，服务端按它给设备起名 */
    private var webUA: String = ""
    /**
     * WebView 自己能不能做 passkey（`WEB_AUTHENTICATION`，系统 WebView 够新才有）。能的话页面直接
     * 用 navigator.credentials，系统弹的是和别的 App 一样的 passkey 面板，不用跳浏览器；不能才走
     * device flow（Login.kt + Custom Tabs）。桥的 hello 回信里带着它，页面据此选路。
     */
    var webAuthn = false
        private set

    private val main = Handler(Looper.getMainLooper())
    private val pushRoute = Runnable { bridge?.route() }
    private val onRoute: () -> Unit = {
        main.removeCallbacks(pushRoute)
        main.postDelayed(pushRoute, 150)
    }
    private val onUpdate: () -> Unit = { bridge?.update(AppUpdate.state(this)) }
    private val io = Executors.newSingleThreadExecutor()
    /** What other apps shared here, until the page has taken it */
    private val shared by lazy { SharedFiles(this) }
    /** 正在进行的那次 passkey 登录；null = 没有 */
    private var login: LoginRun? = null

    private class LoginRun(val reauth: Boolean) {
        @Volatile var cancelled = false
        var start: Login.Start? = null
        var overlay: View? = null
    }

    private var fileCb: ValueCallback<Array<Uri>>? = null
    private val pickFiles = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { r ->
        val cb = fileCb ?: return@registerForActivityResult
        fileCb = null
        val data = r.data
        if (r.resultCode != RESULT_OK || data == null) return@registerForActivityResult cb.onReceiveValue(null)
        // 多选时结果在 clipData 里，FileChooserParams.parseResult 只认单个 data
        val clip = data.clipData
        val uris = if (clip != null) Array(clip.itemCount) { clip.getItemAt(it).uri }
        else data.data?.let { arrayOf(it) }
        cb.onReceiveValue(uris)
    }

    /** Where the next scan result goes; null = the scan was started by nobody (Activity recreated) */
    private var scanCb: ((String) -> Unit)? = null
    private val scanner = registerForActivityResult(ScanContract()) { r ->
        val cb = scanCb
        scanCb = null
        r.contents?.let { cb?.invoke(it) } // null = backed out / camera denied: nothing to say
    }

    /** Scan a QR code with the camera (ZXing's own screen, which also asks for the CAMERA permission). */
    private fun scanQR(cb: (String) -> Unit) {
        scanCb = cb
        scanner.launch(
            ScanOptions().setDesiredBarcodeFormats(ScanOptions.QR_CODE).setPrompt(L("扫电脑上「添加设备」里的二维码", "Scan the QR code under “Add device” on your computer"))
                .setBeepEnabled(false).setOrientationLocked(false),
        )
    }

    /**
     * The pair page's scan button (bridge `scan`). The QR is the pairing link `https://host/?pair=CODE`
     * (remote.PairURL). Same server → hand the code back to the page, which submits it like a typed one.
     * Another server → the person is switching machines: load that link, as if pasted on the setup screen.
     * Never load an arbitrary URL from a QR: only https gerdr pairing links, everything else is an error.
     * A pinned server's link (`gerdr://…&fp=`, Pinned.kt) counts as one: [pairLink] saves its pin and turns it into
     * `https://<host>/?pair=…`.
     */
    fun scanPair() = scanQR { raw ->
        val u = pairLink(raw)
        val code = u?.getQueryParameter("pair")
        when {
            u == null || code.isNullOrEmpty() || u.scheme != "https" ->
                bridge?.scanResult(null, getString(R.string.servers_invalid_qr))
            Server.origin(u) == origin -> bridge?.scanResult(code, null)
            this is WindowActivity -> bridge?.scanResult(null, getString(R.string.servers_scan_other_window))
            else -> selectServer(u)
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        Log.init(this)
        AppUpdate.listeners.add(onUpdate)
        MicFocus.start(this)
        // 图标深浅先跟系统明暗（原生那几屏也跟系统走，见 values-night）；页面起来后由 applyTheme 接手
        enableEdgeToEdge(
            statusBarStyle = SystemBarStyle.auto(Color.TRANSPARENT, Color.TRANSPARENT),
            navigationBarStyle = SystemBarStyle.auto(Color.TRANSPARENT, Color.TRANSPARENT),
        )
        root = FrameLayout(this).apply { setBackgroundColor(look.bg) }
        setContentView(root)
        // 系统栏 + 输入法 + 刘海一起垫成 padding：键盘一弹 WebView 就变矮，网页那边看到的
        // 是一次普通的视口变化（和 PWA 上 resizes-content 一样），终端按它重排。
        // 不垫 ime 的话 targetSdk 35 起强制 edge-to-edge，adjustResize 不再生效，键盘直接
        // 盖住终端底下那几行和发件箱。
        //
        // The keyboard slides in over ~250ms, but the listener hears only its end height, up front, so the WebView used
        // to jump to its new height on the first frame while the keyboard was still sliding. Resizing the WebView on
        // every frame of the slide instead was tried and dropped frames: each resize relays the whole page out. So the
        // WebView still changes size once, at the end of a slide that takes room (keyboard coming up) and at the start
        // of one that gives room back, and in between the page moves its chat by a transform, which costs no layout:
        // each frame the bridge tells it how high the keyboard is now and how much of that the padding already holds
        // (Bridge.ime, ui lib/imeLift.ts). Only with a page that says it does this (hello `ime`); an older page, and
        // phones before API 30 (no animation callbacks), keep the one-step change.
        ViewCompat.setOnApplyWindowInsetsListener(root) { v, ins ->
            val b = ins.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
            val ime = ins.getInsets(WindowInsetsCompat.Type.ime()).bottom
            imeEnd = ime
            imeNav = b.bottom
            if (!imeSliding) imeNow = ime
            // Mid-slide this is the end state: hold the smaller of where the keyboard starts and ends, the rest is the
            // page's transform
            val held = if (imeSliding) minOf(imeFrom, ime) else ime
            if (held != imePad) {
                imePad = held
                sendIme() // before the resize: the page waits for its resize event to take the new padding
            }
            v.setPadding(b.left, b.top, b.right, maxOf(b.bottom, held))
            WindowInsetsCompat.CONSUMED
        }
        ViewCompat.setWindowInsetsAnimationCallback(
            root,
            object : WindowInsetsAnimationCompat.Callback(DISPATCH_MODE_STOP) {
                override fun onPrepare(a: WindowInsetsAnimationCompat) {
                    if (a.typeMask and WindowInsetsCompat.Type.ime() == 0 || bridge?.imeLift != true) return
                    imeSliding = true
                    imeFrom = imeNow
                }

                override fun onProgress(
                    ins: WindowInsetsCompat,
                    running: MutableList<WindowInsetsAnimationCompat>,
                ): WindowInsetsCompat {
                    if (!imeSliding) return ins
                    val ime = ins.getInsets(WindowInsetsCompat.Type.ime()).bottom
                    if (ime != imeNow) {
                        imeNow = ime
                        sendIme()
                    }
                    return ins
                }

                override fun onEnd(a: WindowInsetsAnimationCompat) {
                    if (a.typeMask and WindowInsetsCompat.Type.ime() == 0 || !imeSliding) return
                    imeSliding = false
                    imeNow = imeEnd
                    ViewCompat.requestApplyInsets(root) // take the room the keyboard now has (the listener)
                }
            },
        )
        WebView.setWebContentsDebuggingEnabled(BuildInfo.debuggable(this))
        onBackPressedDispatcher.addCallback(this) { back() }
        Pinned.init(this)

        val saved = initialServer()
        if (saved == null) showAddressSetup() else showWeb(saved)
        // Brought back by the system after it was killed, or from the recents list: the intent is the one that first
        // started it, and a file shared then would be offered again
        val again = savedInstanceState != null || intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY != 0
        if (!again) takeShare(intent)
        takeFocus(intent)
    }

    /** singleTask：App 开着时点通知走这里，不重建 Activity */
    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        takeShare(intent)
        takeFocus(intent)
    }

    /**
     * Files (or text) another app shared or opened with Gerdr (SharedFiles). Only the main window takes them; the page
     * asks which conversation they are for.
     */
    private fun takeShare(intent: Intent) {
        if (this is WindowActivity || intent.data?.scheme == "gerdr") return
        val inc = SharedFiles.from(this, intent) ?: return
        intent.action = null
        intent.data = null
        if (inc.uris.isEmpty() && inc.text.isEmpty()) {
            Toast.makeText(this, L("读不到这个文件，换「分享」试试", "Can't read this file; try “Share” instead"), Toast.LENGTH_LONG).show()
            return
        }
        // In front of whatever native screen covers the page; with no server yet, they wait for one to be added
        if (origin != null) {
            serverPicker?.dismiss()
            hideAddressSetup()
            if (errorPage != null) origin?.let { showWeb(Uri.parse(it)) }
        }
        io.execute {
            val add = shared.read(inc)
            runOnUiThread {
                add()
                bridge?.share()
            }
        }
    }

    /** For the page (Bridge.share): what is waiting, null = nothing. */
    fun shareMessage() = shared.message(origin?.let { Pinned.forOrigin(it)?.name?.ifEmpty { null } ?: Uri.parse(it).host }.orEmpty())

    fun shareDone(ids: org.json.JSONArray?) = shared.done(ids)

    /**
     * 点后台通知进来的：带着会话 id（NoticeService.openApp），让页面打开那个会话。页面还没 hello
     * 的话 Bridge 先记着、hello 之后补发。取完就从 intent 上摘掉：转屏之类不重建（configChanges
     * 全接住了），但 Activity 真被系统回收再拉起时 intent 还在，不摘会再跳一次。
     */
    private fun takeFocus(intent: Intent?) {
        if (intent == null) return
        if (intent.action == Intent.ACTION_VIEW && intent.data?.scheme == "gerdr") {
            val raw = intent.dataString.orEmpty()
            intent.action = null
            intent.data = null
            offerLink(raw)
            return
        }
        if (intent.action == ACTION_CHOOSE_SERVER) {
            intent.action = null
            showSetup()
            return
        }
        val from = intent.getStringExtra(NoticeService.EXTRA_SERVER)
        val id = intent.getStringExtra(NoticeService.EXTRA_SESSION)?.ifEmpty { null }
        intent.removeExtra(NoticeService.EXTRA_SERVER)
        intent.removeExtra(NoticeService.EXTRA_SESSION)
        if (from != null && from != origin) {
            if (from !in Server.recent(this)) return
            selectServer(Uri.parse(from))
        } else if (from != null || id != null) {
            serverPicker?.dismiss()
            hideAddressSetup()
            if (id != null && errorPage != null) origin?.let { showWeb(Uri.parse(it)) }
        }
        if (id != null) bridge?.focus(id)
    }

    protected open fun initialServer(): Uri? = Server.load(this)

    /**
     * A pasted / scanned pairing link as the address to open: `https://host/?pair=…` as is, or a pinned server's
     * `gerdr://…?pair=…&fp=…&host=…` (Pinned.kt), whose pin is saved here so the WebView and LanRoute know the
     * certificate and the addresses before the first request. Null = not a link this App can open.
     */
    private fun pairLink(raw: String): Uri? {
        val link = Pinned.parseLink(raw)
        if (link != null) {
            Pinned.save(this, link.origin, link.pin)
            return link.start
        }
        if (raw.trim().startsWith("gerdr:", ignoreCase = true)) return null // a console's invite, or broken
        return Server.parse(raw)
    }

    /**
     * A pinned server's link opened from outside (the system camera scanning the QR, a tapped link): ask first. Any
     * app or web page can fire this intent, and a server added without the person meaning to would be a page that
     * looks like Gerdr in here; pasting and scanning in the App are deliberate already.
     */
    private fun offerLink(raw: String) {
        if (this is WindowActivity) return
        val link = Pinned.parseLink(raw) ?: return Toast.makeText(this, R.string.servers_invalid_qr, Toast.LENGTH_SHORT).show()
        val name = link.pin.name.ifEmpty { Uri.parse(link.origin).host.orEmpty() }
        look.dialog(this, getString(R.string.servers_add), look.lead(getString(R.string.servers_pair_ask, name)),
            getString(R.string.servers_connect)) {
            pairLink(raw)?.let(::selectServer)
        }.show()
    }

    /** Where this window's page starts: the server's root (the page picks the last project). [WindowActivity]: its project */
    protected open fun startUri(server: Uri): Uri = server

    /**
     * The page's "open in new window" on a project: a task of its own (WindowActivity, documentLaunchMode=always), so
     * it sits in the recents list next to this one, like the desktop App's windows. In split screen it opens in the
     * other half.
     */
    fun newWindow(space: String) {
        val server = origin ?: return
        if (space.isEmpty()) return
        var flags = Intent.FLAG_ACTIVITY_NEW_DOCUMENT or Intent.FLAG_ACTIVITY_MULTIPLE_TASK
        if (isInMultiWindowMode) flags = flags or Intent.FLAG_ACTIVITY_LAUNCH_ADJACENT
        startActivity(Intent(this, WindowActivity::class.java)
            .putExtra(WindowActivity.EXTRA_SPACE, space).putExtra(WindowActivity.EXTRA_SERVER, server).addFlags(flags))
    }

    /** The project this window shows (the page's `space`): the window's name in the recents list */
    fun setSpace(name: String) {
        val label = if (name.isEmpty()) getString(R.string.app_name) else "${getString(R.string.app_name)} · $name"
        @Suppress("DEPRECATION")
        setTaskDescription(android.app.ActivityManager.TaskDescription(label))
    }

    /** A hardware keyboard attached and in use (a Bluetooth / USB one, a keyboard case); not the on-screen one. */
    fun hardKeyboard(c: Configuration = resources.configuration) =
        c.keyboard != Configuration.KEYBOARD_NOKEYS && c.hardKeyboardHidden == Configuration.HARDKEYBOARDHIDDEN_NO

    // The manifest takes keyboard / keyboardHidden changes itself (no recreate), so plugging one in lands here
    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        bridge?.keyboard(hardKeyboard(newConfig))
    }

    // Coming back from the background: hold the window's drawing until the page has a frame (holdForPage)
    private var holdDraw: android.view.ViewTreeObserver.OnPreDrawListener? = null

    override fun onRestart() {
        super.onRestart()
        holdForPage()
    }

    /**
     * Back from the background, the WebView's renderer may have been frozen or have dropped its tiles (HyperOS does
     * after a while), and its first frame comes a few hundred ms after the window's. The window drew anyway, empty,
     * so the recents snapshot faded into a black window and then the page popped in. Not drawing the window until the
     * page's visual state is ready (postVisualStateCallback, made for this) keeps the system's snapshot on screen
     * until then, so the page appears in one step. Capped at 600ms so a stuck renderer never holds the window blank.
     */
    private fun holdForPage() {
        val w = web ?: return
        if (holdDraw != null || w.parent == null || w.visibility != View.VISIBLE) return
        val vto = root.viewTreeObserver
        val hold = android.view.ViewTreeObserver.OnPreDrawListener { false }
        holdDraw = hold
        vto.addOnPreDrawListener(hold)
        val release = Runnable {
            if (holdDraw !== hold) return@Runnable
            holdDraw = null
            root.viewTreeObserver.removeOnPreDrawListener(hold)
            root.invalidate()
        }
        w.postVisualStateCallback(0, object : WebView.VisualStateCallback() {
            override fun onComplete(requestId: Long) = release.run()
        })
        root.postDelayed(release, 600)
    }

    private var pausedAt = 0L // SystemClock.elapsedRealtime, 0 = never

    override fun onResume() {
        super.onResume()
        resumed.incrementAndGet()
        front = true
        val away = if (pausedAt == 0L) 0 else SystemClock.elapsedRealtime() - pausedAt
        Log.i("App", "in front" + if (pausedAt == 0L) "" else " after ${away / 1000} s away")
        if (away > 5000) UiCache.distrust()
        web?.onResume()
        // 回前台：人可能已经从公司回到家了，重新探一次局域网
        LanRoute.reprobe()
        // 每次回前台都确认一下服务在跑：Android 12+ 不许从后台起前台服务，被系统杀过之后
        // 只有这一刻能再起。已经在跑的话这一下是空操作
        NoticeService.start(this)
        askNotifyOnce()
        bridge?.notifyState(notifyState())
        AppUpdate.maybeCheck(this)
    }

    /**
     * 通知默认开着，但 Android 13+ 的通知权限要运行时问 —— 不问的话装上之后一条都收不到、
     * 也没人告诉你为什么。只问一次（拒了就去设置里那个开关上再点），而且等登录过了再问：
     * 第一屏就弹权限框，人还不知道这个 App 是干嘛的。
     */
    private fun askNotifyOnce() {
        if (android.os.Build.VERSION.SDK_INT < 33 || NoticeService.canNotify(this)) return
        if (!NoticeService.enabled(this)) return
        val o = origin ?: return
        if (cookieToken(o) == null) return
        val prefs = getSharedPreferences("notify", MODE_PRIVATE)
        if (prefs.getBoolean("asked", false)) return
        prefs.edit().putBoolean("asked", true).apply()
        askNotify.launch(android.Manifest.permission.POST_NOTIFICATIONS)
    }

    override fun onPause() {
        resumed.decrementAndGet()
        front = false
        pausedAt = SystemClock.elapsedRealtime()
        Log.i("App", "out of front")
        // 页面那边会收到 visibilitychange（hidden），终端的「回前台发探针、僵了就重连」照常工作
        // Labs "stay connected in the background", or a call going on (setCall): the page keeps running instead
        if (!keepConnected && !inCall) web?.onPause()
        CookieManager.getInstance().flush()
        super.onPause()
    }

    /** Labs "stay connected in the background" (the page's config keepConnected, sent over the bridge; kept here too) */
    private val keepConnected get() = getSharedPreferences("app", MODE_PRIVATE).getBoolean("keepConnected", false)

    /**
     * Stay connected in the background: the page keeps its /ws open and keeps handling what comes in, so it is current
     * the moment the App comes back instead of catching up then. What stops that by default is web.onPause in onPause,
     * so this skips it. Off by default: it costs data and battery, and a connected remote page keeps the computer awake
     * (server/ws.go).
     *
     * The renderer's priority is not part of this switch: it stays the WebView's default (IMPORTANT, not waived when
     * hidden) either way. Setting waivedWhenNotVisible = true for "off" (as 4799143 did) let HyperOS demote and freeze
     * the renderer once the App had been in the background ~20s, and every return then showed the window black for a
     * few frames, between the recents snapshot fading out and the renderer's first frame.
     */
    fun setKeepConnected(on: Boolean) {
        getSharedPreferences("app", MODE_PRIVATE).edit().putBoolean("keepConnected", on).apply()
    }

    /** This window is resumed (`resumed` counts all of them) */
    private var front = false

    /** The page has a live voice call going on (bridge `call`) */
    private var inCall = false

    /**
     * A live voice call started or ended in the page (an add-on's g.call, bridge `call`). While it lasts the call goes
     * on with the App in the background or the phone locked: the WebView isn't paused (onPause), CallService holds a
     * microphone foreground service with its "in a call" notification, and the screen stays on while the App shows.
     * Ending it puts both back, pausing the WebView now when the window is already in the background.
     */
    fun setCall(on: Boolean, title: String = "") {
        if (on) {
            window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
            CallService.start(this, title)
        } else {
            if (!inCall) return
            window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
            CallService.stop(this)
            if (!front && !keepConnected) web?.onPause()
        }
        inCall = on
    }

    /**
     * The notification's hang-up button (CallService): the page ends the call and then says so (`call` off). A page
     * that doesn't answer in 5s (frozen, or gone) loses the service anyway, so the button always ends the notification.
     */
    fun hangUpCall() {
        val b = bridge
        if (b == null || !b.ready) return setCall(false)
        b.callHangUp()
        main.postDelayed({ if (inCall) setCall(false) }, 5000)
    }

    override fun onDestroy() {
        setCall(false)
        AppUpdate.listeners.remove(onUpdate)
        LanRoute.listeners.remove(onRoute)
        serverPicker?.dismiss()
        dropWeb()
        io.shutdownNow()
        super.onDestroy()
    }

    // ---- 填地址那一屏 ----

    private var addressSetup: View? = null
    private var serverPicker: Dialog? = null

    fun showSetup() {
        if (this is WindowActivity) {
            startActivity(Intent(this, MainActivity::class.java).setAction(ACTION_CHOOSE_SERVER))
            return
        }
        val recent = Server.recent(this)
        if (recent.isEmpty()) return showAddressSetup()
        if (serverPicker?.isShowing == true) return
        hideAddressSetup()
        val context = pageLight?.let { light ->
            val night = if (light) Configuration.UI_MODE_NIGHT_NO else Configuration.UI_MODE_NIGHT_YES
            val themeConfig = Configuration(resources.configuration).apply {
                uiMode = (uiMode and Configuration.UI_MODE_NIGHT_MASK.inv()) or night
            }
            ContextThemeWrapper(this, R.style.Theme_Gerdr).apply {
                applyOverrideConfiguration(themeConfig)
            }
        } ?: this
        val style = Look(context)
        val list = LinearLayout(context).apply { orientation = LinearLayout.VERTICAL }
        for (server in recent) {
            val current = server == origin
            val label = buildSpannedString {
                // A pinned server's origin is a made-up name (….gerdr.invalid): show the computer's name and transport instead
                val pin = Pinned.forOrigin(server)
                val pinName = pin?.name?.takeIf { it.isNotEmpty() }
                append(pinName ?: server)
                val sub = listOfNotNull(
                    if (pin != null) pinnedSubtitle(server, pin) else null,
                    if (current) getString(R.string.servers_current) else null,
                ).joinToString(" · ")
                if (sub.isNotEmpty()) {
                    append('\n')
                    inSpans(ForegroundColorSpan(style.muted), RelativeSizeSpan(0.85f)) { append(sub) }
                }
            }
            val row = style.button(label, primary = false, selected = current).apply {
                gravity = Gravity.START or Gravity.CENTER_VERTICAL
                minimumHeight = dp(48)
                setOnClickListener {
                    serverPicker?.dismiss()
                    if (!current) selectServer(Uri.parse(server))
                }
            }
            list.addView(row, LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT).apply {
                if (list.childCount > 0) topMargin = dp(8)
            })
        }
        serverPicker = style.dialog(this, getString(R.string.servers_title), list, getString(R.string.servers_add)) {
            showAddressSetup()
        }.apply {
            setOnDismissListener { if (serverPicker === this) serverPicker = null }
            show()
        }
    }

    private fun showAddressSetup() {
        if (addressSetup != null) return
        val col = page()
        logo(col)
        val card = cardBox()
        col.addView(card, LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT))
        card.addView(look.title(getString(R.string.servers_add)))
        card.addView(
            look.lead(getString(R.string.servers_add_help)),
            LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT).apply { topMargin = dp(6) },
        )
        val input = look.input("https://gerdr.example.com").apply {
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_URI
            imeOptions = EditorInfo.IME_ACTION_GO
            setSingleLine()
        }
        card.addView(input, LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT).apply { topMargin = dp(16) })
        val err = look.text("", 13f, look.bad).apply { visibility = View.GONE }
        card.addView(err, LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT).apply { topMargin = dp(8) })
        val go = look.button(getString(R.string.servers_connect), primary = true)
        card.addView(go, LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT).apply { topMargin = dp(12) })
        val scan = look.button(getString(R.string.servers_scan), primary = false)
        card.addView(scan, LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT).apply { topMargin = dp(8) })
        card.addView(look.button(getString(R.string.servers_via_connect), primary = false).apply {
            setOnClickListener { showConnectSetup() }
        }, LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT).apply { topMargin = dp(8) })
        if (web != null) {
            card.addView(look.button(getString(android.R.string.cancel), primary = false).apply {
                setOnClickListener { hideAddressSetup() }
            }, LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT).apply { topMargin = dp(8) })
        }

        val submit = {
            val u = pairLink(input.text.toString())
            when {
                u == null -> {
                    err.setText(R.string.servers_invalid_address)
                    err.visibility = View.VISIBLE
                }
                // release 包在网络层就拦明文（没开 usesCleartextTraffic），这里先说清楚，
                // 别让人看着一个「连不上」去猜
                u.scheme == "http" && !BuildInfo.debuggable(this) && !Server.isLocalHost(u.host) -> {
                    err.setText(R.string.servers_require_https)
                    err.visibility = View.VISIBLE
                }
                else -> selectServer(u)
            }
        }
        go.setOnClickListener { submit() }
        // The QR is the pairing link that can be pasted here. Only take actual pairing links: any other QR
        // would otherwise become "the server" and load some stranger's page inside the app
        scan.setOnClickListener {
            scanQR { raw ->
                if (!card.isAttachedToWindow) return@scanQR
                if (Pinned.parseLink(raw) == null && Server.parse(raw)?.getQueryParameter("pair").isNullOrEmpty()) {
                    err.setText(R.string.servers_invalid_qr)
                    err.visibility = View.VISIBLE
                } else {
                    input.setText(raw.trim())
                    submit()
                }
            }
        }
        input.setOnEditorActionListener { _, id, _ ->
            if (id == EditorInfo.IME_ACTION_GO) { submit(); true } else false
        }
        addressSetup = scroll(col).apply {
            setBackgroundColor(look.bg)
            isClickable = true
            isFocusableInTouchMode = true
            root.addView(this, FrameLayout.LayoutParams(MATCH_PARENT, MATCH_PARENT))
            requestFocus()
        }
        web?.importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS
        applyBars()
    }

    private var connectScreen: ConnectScreen? = null

    /** Gerdr Connect's card in place of the address form (ConnectScreen.kt) */
    private fun showConnectSetup() {
        hideAddressSetup()
        val col = page()
        logo(col)
        val card = cardBox()
        col.addView(card, LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT))
        val screen = ConnectScreen(this, look, onLink = { raw ->
            hideConnectSetup()
            pairLink(raw)?.let(::selectServer)
        }, onBack = {
            hideConnectSetup()
            showAddressSetup()
        })
        connectScreen = screen
        card.addView(screen.view, LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT))
        addressSetup = scroll(col).apply {
            setBackgroundColor(look.bg)
            isClickable = true
            isFocusableInTouchMode = true
            root.addView(this, FrameLayout.LayoutParams(MATCH_PARENT, MATCH_PARENT))
            requestFocus()
        }
        web?.importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS
        applyBars()
    }

    private fun hideConnectSetup() = hideAddressSetup()

    private fun hideAddressSetup() {
        connectScreen?.close() // its view is the one in addressSetup's place, if any
        connectScreen = null
        val view = addressSetup ?: return
        WindowInsetsControllerCompat(window, view).hide(WindowInsetsCompat.Type.ime())
        root.removeView(view)
        addressSetup = null
        web?.importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_AUTO
        web?.requestFocus()
        applyBars()
    }

    /**
     * The keyboard for a box the page put the caret in by itself, before anything was touched: Chromium raises none
     * then (android.ts raiseKeyboard asks). It needs the WebView to have the system's focus, which in touch mode nobody
     * gives it: hence the requestFocus wherever it comes in front. Without that a touch does, but not one the page keeps
     * for itself, like the "hold to talk" in the middle of a box: right after the App opened, tapping it only drew the
     * box's ring, and no keyboard came.
     */
    fun showKeyboard() {
        WindowInsetsControllerCompat(window, web ?: return).show(WindowInsetsCompat.Type.ime())
    }

    private fun selectServer(url: Uri) {
        val o = Server.origin(url)
        // A device may switch immediately after pairing, without ever leaving the foreground.
        if (web != null && origin != o) CookieManager.getInstance().flush()
        Server.save(this, o)
        setSpace("")
        showWeb(Uri.parse(o), url)
        NoticeService.start(this)
    }

    // ---- 原生那几屏共用的骨架（样式在 Look.kt）----

    /** 居中的一列，最宽 400dp（配对页 .card 的 max-width）：平板 / 横屏上不拉成一长条 */
    private fun page() = object : LinearLayout(this) {
        override fun onMeasure(w: Int, h: Int) {
            val cap = minOf(View.MeasureSpec.getSize(w), dp(400) + paddingLeft + paddingRight)
            super.onMeasure(View.MeasureSpec.makeMeasureSpec(cap, View.MeasureSpec.EXACTLY), h)
        }
    }.apply {
        orientation = LinearLayout.VERTICAL
        setPadding(dp(16), dp(24), dp(16), dp(24))
    }

    /** 竖着放不下（键盘弹起、横屏）时能滚；放得下就上下居中 */
    private fun scroll(col: View) = android.widget.ScrollView(this).apply {
        isFillViewport = true
        val center = FrameLayout(this@MainActivity)
        center.addView(col, FrameLayout.LayoutParams(WRAP_CONTENT, WRAP_CONTENT, Gravity.CENTER))
        addView(center, FrameLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT))
    }

    private fun logo(col: LinearLayout) = col.addView(
        android.widget.ImageView(this).apply { setImageResource(R.drawable.ic_launcher_art) },
        LinearLayout.LayoutParams(dp(56), dp(56)).apply { gravity = Gravity.CENTER_HORIZONTAL; bottomMargin = dp(20) },
    )

    private fun cardBox() = LinearLayout(this).apply {
        orientation = LinearLayout.VERTICAL
        background = look.card()
        setPadding(dp(22), dp(22), dp(22), dp(22))
    }

    // ---- WebView ----

    /** [start]: the full address to open first (a pairing link carries `?pair=`); by default this window's start ([startUri]) */
    @SuppressLint("SetJavaScriptEnabled")
    private fun showWeb(server: Uri, start: Uri = startUri(server)) {
        serverPicker?.dismiss()
        hideAddressSetup()
        dropWeb()
        root.removeAllViews()
        val o = Server.origin(server)
        origin = o
        pageLight = null
        pageFullscreen = false
        applyBars()
        val w = WebView(this)
        w.setBackgroundColor(getColor(R.color.bg))
        w.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            allowFileAccess = false
            allowContentAccess = false
            mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
            // 系统字体放大会按比例改网页字号 —— 终端的行列数是按字宽量出来的，放大后整屏对不齐
            textZoom = 100
            // It's an app UI, not a document: a stray pinch zooms the whole layout and leaves it off-screen
            setSupportZoom(false)
            builtInZoomControls = false
            // target=_blank / window.open 走 onCreateWindow，在那儿转给系统浏览器
            setSupportMultipleWindows(true)
            javaScriptCanOpenWindowsAutomatically = true
            // 服务端的设备列表按 UA 起名，带上这一截才分得出「App」和「手机浏览器」
            // GerdrPortFrames: a pinned server may show its local ports in frames here (server/portapi.go appFrames)
            userAgentString = "$userAgentString GerdrApp/${BuildInfo.version(this@MainActivity)} GerdrPortFrames/1"
            webUA = userAgentString
        }
        // 让页面自己的 passkey（navigator.credentials）走系统的凭据面板。FOR_APP 这一档下 WebAuthn
        // 的 origin 是 `android:apk-key-hash:<签名证书的哈希>`，不是网页的 https origin —— 服务端得认这个
        // origin，还要在 /.well-known/assetlinks.json 里把这个 App 的签名指纹列出来（RP ID 那个域名
        // 授权给这个 App），两样都由 gerdr 服务端给，见 docs/dev/ANDROID.md。系统 WebView 太旧（没有这个
        // feature）就关着，页面照 hello 里的 webauthn=false 走 device flow 那条退路。
        // A pinned server (Pinned.kt) has no real domain, so no passkey can be made or used for it (and no
        // assetlinks to vouch for this App): the App key is the factor there, so the WebView doesn't offer passkeys
        webAuthn = WebViewFeature.isFeatureSupported(WebViewFeature.WEB_AUTHENTICATION) && Pinned.forOrigin(o) == null
        if (webAuthn) {
            WebSettingsCompat.setWebAuthenticationSupport(w.settings, WebSettingsCompat.WEB_AUTHENTICATION_SUPPORT_FOR_APP)
        }
        CookieManager.getInstance().apply {
            setAcceptCookie(true)
            setAcceptThirdPartyCookies(w, false)
        }
        w.webViewClient = Client()
        w.webChromeClient = chrome
        w.setDownloadListener { url, ua, disposition, mime, _ -> download(url, ua, disposition, mime) }
        web = w
        bridge = Bridge(this, w, o)
        root.addView(w, FrameLayout.LayoutParams(MATCH_PARENT, MATCH_PARENT))
        w.requestFocus()
        showLoading(server.host ?: o)
        // 「直连 / 中继」一变就告诉页面（顶栏那个标签）。连接开开关关很密（一个页面加载就是
        // 十几条），攒 150ms 发一次
        LanRoute.listeners.add(onRoute)
        // 先装好局域网换路的代理再加载：装之前发出去的请求不走代理（LanRoute 的注释）
        if (this is WindowActivity && Server.load(this)?.let(Server::origin) != o) {
            w.loadUrl(start.toString())
        } else {
            LanRoute.install(this, server) { if (web === w) w.loadUrl(start.toString()) }
        }
    }

    // ---- 加载中 ----

    private var loading: View? = null
    private var loadingBar: android.widget.ProgressBar? = null

    /**
     * 页面画出来之前盖一层「正在连接」。不盖的话那段时间只有 WebView 的深底色 —— 隧道窄的时候
     * 第一次打开要经中继下载整份界面（herdr-web 实测窄隧道上二三十秒），人对着一块黑屏只会以为卡死了
     * （用户报的「输完地址就黑屏」）。页面一 hello（Bridge）或 onPageFinished 就淡出。
     */
    /** A pinned server's host is a made-up name (`<fp prefix>.gerdr.invalid`): show the computer's name instead */
    private fun displayName(host: String): String = Pinned.forHost(host)?.name?.takeIf { it.isNotEmpty() } ?: host

    /** Human-readable transport/address line for a pinned server in the picker (hides internal *.gerdr.invalid origins). */
    private fun pinnedSubtitle(server: String, pin: Pinned.Pin): String? {
        if (pin.connect != null) return getString(R.string.connect_title)
        val host = Uri.parse(server).host.orEmpty()
        if (!host.endsWith(".gerdr.invalid", ignoreCase = true)) return server
        return pin.relay ?: pin.direct.firstOrNull()
    }

    private fun showLoading(host: String) {
        hideLoading(fade = false)
        val box = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER
            setBackgroundColor(look.bg)
            isClickable = true
        }
        val logo = android.widget.ImageView(this).apply { setImageResource(R.drawable.ic_launcher_art) }
        box.addView(logo, LinearLayout.LayoutParams(dp(64), dp(64)))
        val spin = android.widget.ProgressBar(this).apply {
            isIndeterminate = true
            indeterminateTintList = android.content.res.ColorStateList.valueOf(look.brand)
        }
        box.addView(spin, LinearLayout.LayoutParams(dp(28), dp(28)).apply { topMargin = dp(28) })
        box.addView(
            look.text(L("正在连接 ${displayName(host)}…", "Connecting to ${displayName(host)}…"), 14f, look.muted).apply { gravity = Gravity.CENTER },
            LinearLayout.LayoutParams(WRAP_CONTENT, WRAP_CONTENT).apply { topMargin = dp(16) },
        )
        // 真实进度（WebChromeClient.onProgressChanged），细细一条，让人看见「在动」
        val bar = android.widget.ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal).apply {
            max = 100
            progressTintList = android.content.res.ColorStateList.valueOf(look.brand)
            progressBackgroundTintList = android.content.res.ColorStateList.valueOf(look.line)
        }
        box.addView(bar, LinearLayout.LayoutParams(dp(160), dp(3)).apply { topMargin = dp(14) })
        val slow = look.text(
            L(
                "网络比较慢。第一次打开要下载一次界面（之后有缓存，会快很多）。",
                "The network is slow. The first time, the interface has to be downloaded; after that it is cached and much faster.",
            ),
            12f, look.muted,
        ).apply {
            gravity = Gravity.CENTER
            visibility = View.INVISIBLE
        }
        box.addView(slow, LinearLayout.LayoutParams(dp(260), WRAP_CONTENT).apply { topMargin = dp(16) })
        box.addView(look.button(getString(R.string.servers_switch), primary = false).apply {
            setOnClickListener { showSetup() }
        }, LinearLayout.LayoutParams(WRAP_CONTENT, WRAP_CONTENT).apply { topMargin = dp(12) })
        main.postDelayed({ if (loading === box) slow.visibility = View.VISIBLE }, 6_000)
        root.addView(box, FrameLayout.LayoutParams(MATCH_PARENT, MATCH_PARENT))
        loading = box
        loadingBar = bar
    }

    fun hideLoading(fade: Boolean = true) {
        val v = loading ?: return
        loading = null
        loadingBar = null
        if (!fade) return root.removeView(v)
        v.animate().alpha(0f).setDuration(180).withEndAction { root.removeView(v) }.start()
    }

    private fun dropWeb() {
        hideLoading(fade = false)
        errorPage?.let(root::removeView)
        errorPage = null
        chrome.onHideCustomView() // a fullscreen video belongs to the WebView being dropped
        login?.let { endLogin(it, "cancel", null) }
        bridge?.reset()
        bridge = null
        web?.let {
            root.removeView(it)
            it.destroy()
        }
        web = null
    }

    private var errorPage: View? = null

    /** 整屏的「连不上」：[title] 一句话说是什么事，[detail] 是原因（系统给的错误码之类，等宽小字） */
    private fun showError(title: String, detail: String?) {
        hideLoading(fade = false)
        val o = origin ?: return
        errorPage?.let(root::removeView)
        val col = page()
        logo(col)
        val card = cardBox()
        col.addView(card, LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT))
        card.addView(look.title(title))
        // 完整地址（带 https:// 和端口）：连不上时人第一件事是核对是不是填错了 / 换了地址
        card.addView(
            look.text(L("当前服务器", "Current server"), 12f, look.muted),
            LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT).apply { topMargin = dp(14) },
        )
        card.addView(
            // A pinned server's origin is a made-up name (….gerdr.invalid) that says nothing: its computer's name does
            look.text(Pinned.forOrigin(o)?.name?.takeIf { it.isNotEmpty() } ?: o, 15f, look.fg).apply { setTextIsSelectable(true) },
            LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT).apply { topMargin = dp(2) },
        )
        if (!detail.isNullOrBlank()) {
            card.addView(
                look.text(detail, 12f, look.muted).apply {
                    typeface = Typeface.MONOSPACE
                    background = look.shape(look.ctl, look.line, 6)
                    setPadding(dp(10), dp(8), dp(10), dp(8))
                    setTextIsSelectable(true)
                },
                LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT).apply { topMargin = dp(14) },
            )
        }
        val row = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL }
        val retry = look.button(L("重试", "Retry"), primary = true)
        val change = look.button(getString(R.string.servers_switch), primary = false)
        row.addView(retry, LinearLayout.LayoutParams(0, WRAP_CONTENT, 1f))
        row.addView(change, LinearLayout.LayoutParams(0, WRAP_CONTENT, 1f).apply { marginStart = dp(8) })
        card.addView(row, LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT).apply { topMargin = dp(18) })
        retry.setOnClickListener { showWeb(Uri.parse(o)) }
        change.setOnClickListener { showSetup() }
        // 实底挡住底下那个 WebView（它可能停在半张页面上）
        val box = scroll(col).apply {
            setBackgroundColor(look.bg)
            isClickable = true
        }
        errorPage = box
        root.addView(box, FrameLayout.LayoutParams(MATCH_PARENT, MATCH_PARENT))
        addressSetup?.bringToFront()
    }

    private inner class Client : WebViewClient() {
        override fun shouldOverrideUrlLoading(view: WebView, req: WebResourceRequest): Boolean {
            val u = req.url
            return when (u.scheme) {
                "http", "https" -> {
                    // Keep an authenticated port frame and its redirects inside the page.
                    // Top-level links still open in the system browser.
                    if (!req.isForMainFrame && Server.isPortFrame(origin, u)) false
                    else if (Server.origin(u) == origin || Server.isLocalHost(u.host)) false
                    else { openExternal(u.toString()); true }
                }
                "about", "blob", "data" -> false
                else -> { openExternal(u.toString()); true } // mailto: / tel: / intent: ……
            }
        }

        /** A pinned server's code files come from the App's own cache, as the WebView keeps none of them (UiCache.kt) */
        override fun shouldInterceptRequest(view: WebView, req: WebResourceRequest): WebResourceResponse? =
            shared.intercept(origin, req) ?: UiCache.intercept(this@MainActivity, origin, req)

        override fun onPageFinished(view: WebView, url: String?) {
            if (view === web) Log.i("App", "page finished loading")
            if (view === web) hideLoading() // 兜底：页面里没接桥的旧版服务端不会 hello
        }

        override fun onPageStarted(view: WebView, url: String?, favicon: android.graphics.Bitmap?) {
            if (view === web) Log.i("App", "page started loading")
            if (view === web) bridge?.reset() // 新页面要重新 hello，旧的回信通道已经作废
            // Paired just now, maybe: the pairing page loads this one with the cookie it got. Chromium writes cookies
            // to disk within half a minute, and onPause does; an App killed before either had to be paired again
            if (view === web) CookieManager.getInstance().flush()
        }

        override fun onReceivedError(view: WebView, req: WebResourceRequest, err: WebResourceError) {
            if (view === web && req.isForMainFrame) Log.w("App", "page failed: ${err.errorCode} ${err.description}")
            if (view === web && req.isForMainFrame) showError(L("连不上这台 Gerdr", "Can't reach this Gerdr"), err.description?.toString())
        }

        override fun onReceivedHttpError(view: WebView, req: WebResourceRequest, response: WebResourceResponse) {
            if (view === web && loading != null && req.isForMainFrame && response.statusCode >= 500) {
                showError(L("连不上这台 Gerdr", "Can't reach this Gerdr"), "HTTP ${response.statusCode}")
            }
        }

        /**
         * **Refuse by default, never proceed unconditionally**: that would switch TLS off altogether, and this WebView
         * runs agents that can drive the whole computer. A server behind a domain always has a properly issued
         * certificate (ACME, REMOTE.md), and its LAN port serves the same one (by SNI), so there is nothing to wave
         * through for those.
         *
         * The one exception is a pinned server (Pinned.kt, docs/dev/MULTIHOST.md "Phones without a domain"): its
         * peer port's certificate is self-signed, and the pairing link carried its fingerprint. For that host only,
         * and only when the leaf's fingerprint equals the pin, the error is accepted; any other certificate there
         * (another machine on that address, a relay that isn't routing to it) is refused like everywhere else.
         * Errors on subresources are refused the same way, without the full-screen error.
         */
        override fun onReceivedSslError(view: WebView, handler: SslErrorHandler, error: SslError) {
            val u = Uri.parse(error.url)
            val pin = Pinned.forHost(u.host)
            // wss too: the WebView remembers a host let through, but forgets it at any response without a certificate
            // error, and a file from UiCache is one. Then the page's WebSocket has to ask again, for every connection
            if (pin != null && (u.scheme == "https" || u.scheme == "wss") && Pinned.fingerprint(error.certificate) == pin.fp) {
                handler.proceed()
                return
            }
            handler.cancel()
            if (view === web && Server.origin(u) == origin) {
                if (pin != null) showError(
                    L("证书和配对时的不一致", "Not the computer you paired with"),
                    L(
                        "这个地址上回应的不是配对的那台电脑（证书指纹对不上）。在电脑上重新出一个配对码再连。",
                        "What answers at this address has a different certificate. Make a new pairing code on the computer and connect again.",
                    ),
                )
                else showError(
                    L("证书不被这台手机信任", "This phone doesn't trust the certificate"),
                    L("App 只认正式签发的证书（比如 ACME 签的），自签的不行。", "The App only takes certificates from a public authority (ACME, for example), not self-signed ones."),
                )
            }
        }

        /** 系统内存吃紧时会杀掉渲染进程；不接这个，App 会跟着一起崩 */
        override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
            val o = origin ?: return true
            if (view === web) showWeb(Uri.parse(o))
            return true
        }
    }

    private inner class Chrome : WebChromeClient() {
        override fun onProgressChanged(view: WebView, newProgress: Int) {
            if (view === web) loadingBar?.progress = newProgress
        }

        override fun onShowFileChooser(
            view: WebView, cb: ValueCallback<Array<Uri>>, params: FileChooserParams,
        ): Boolean {
            fileCb?.onReceiveValue(null)
            fileCb = cb
            val intent = params.createIntent()
            if (params.mode == FileChooserParams.MODE_OPEN_MULTIPLE) intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true)
            // createIntent only uses the first accept type, so the composer's "image/*,video/*" would offer images
            // alone. Hand the picker all of them instead.
            val types = params.acceptTypes.flatMap { it.split(',') }.map { it.trim() }.filter { it.isNotEmpty() }
            if (types.size > 1) {
                intent.type = "*/*"
                intent.putExtra(Intent.EXTRA_MIME_TYPES, types.toTypedArray())
            }
            return try {
                pickFiles.launch(intent)
                true
            } catch (_: ActivityNotFoundException) {
                fileCb = null
                cb.onReceiveValue(null)
                true
            }
        }

        /**
         * 新窗口（`target=_blank`、`window.open`）：拿一个临时 WebView 接住它要去的地址，
         * 转给系统浏览器。文件查看器「新标签打开」那条是 `/_f/` 签名链接，不靠 cookie，
         * 在浏览器里一样打得开。
         */
        override fun onCreateWindow(view: WebView, isDialog: Boolean, isUserGesture: Boolean, resultMsg: Message): Boolean {
            val tmp = WebView(this@MainActivity)
            tmp.webViewClient = object : WebViewClient() {
                override fun shouldOverrideUrlLoading(v: WebView, r: WebResourceRequest): Boolean {
                    openExternal(r.url.toString())
                    v.destroy()
                    return true
                }
            }
            (resultMsg.obj as WebView.WebViewTransport).webView = tmp
            resultMsg.sendToTarget()
            return true
        }

        /**
         * A <video> without a poster attribute gets this as its poster. WebView's own default is a grey box with a
         * big play circle, stretched over the whole element, and a poster stays up until playback starts or a seek,
         * covering an already decoded first frame. Transparent instead: the page's own background (or the frame, once
         * the page seeks) shows through.
         */
        override fun getDefaultVideoPoster(): Bitmap = Bitmap.createBitmap(1, 1, Bitmap.Config.ARGB_8888)

        /**
         * The microphone, for Gerdr's own page only (voice input in an add-on: getUserMedia). The camera stays
         * refused. A file the viewer shows (a user's HTML in a sandboxed frame, `/_f/…`) is served from the same
         * host, so the origin alone can't tell it apart; such a frame has no `allow="microphone"` and Chromium
         * refuses it before asking us. Android's own RECORD_AUDIO permission is asked for the first time a page
         * wants the mic, then the page's request is granted or refused with the answer.
         */
        override fun onPermissionRequest(request: PermissionRequest) {
            val page = web?.url?.let { Uri.parse(it) }
            val sameHost = page != null && request.origin.host == page.host && request.origin.port == page.port
            if (!sameHost || !request.resources.contentEquals(arrayOf(PermissionRequest.RESOURCE_AUDIO_CAPTURE))) {
                return request.deny()
            }
            if (ContextCompat.checkSelfPermission(this@MainActivity, android.Manifest.permission.RECORD_AUDIO) ==
                PackageManager.PERMISSION_GRANTED
            ) {
                return request.grant(request.resources)
            }
            micRequest?.deny()
            micRequest = request
            askMic.launch(android.Manifest.permission.RECORD_AUDIO)
        }

        override fun onPermissionRequestCanceled(request: PermissionRequest) {
            if (micRequest == request) micRequest = null
        }

        /**
         * A <video>'s fullscreen button. WebView doesn't do element fullscreen on its own: it hands us the
         * player as a View and the host has to show it. Without this override the button silently does nothing.
         * Added to the decor view, not `root`: root is padded by the system-bar insets.
         */
        override fun onShowCustomView(view: View, callback: CustomViewCallback) {
            if (video != null) return callback.onCustomViewHidden()
            video = view
            videoCb = callback
            view.setBackgroundColor(Color.BLACK)
            (window.decorView as FrameLayout).addView(view, FrameLayout.LayoutParams(MATCH_PARENT, MATCH_PARENT))
            applyBars()
        }

        override fun onHideCustomView() {
            val v = video ?: return
            video = null
            (window.decorView as FrameLayout).removeView(v)
            videoCb?.onCustomViewHidden()
            videoCb = null
            applyBars()
        }
    }

    private val chrome = Chrome()
    /** The video currently shown fullscreen (see [Chrome.onShowCustomView]); null = none */
    private var video: View? = null
    private var videoCb: WebChromeClient.CustomViewCallback? = null

    // ---- passkey 登录（device flow，见 Login.kt）----

    /**
     * 配对页上点「用 passkey 登录 / 验证」、而 WebView 自己做不了 passkey（[webAuthn] 为 false）
     * 时进来。[reauth] = 这台设备配过对、只是该重验了：带着现有凭据（设备 cookie）去发起，
     * 批准之后服务端当场续上，cookie 不用换。
     */
    fun startLogin(reauth: Boolean) {
        val o = origin ?: return
        if (login != null) return
        val run = LoginRun(reauth)
        login = run
        val cookie = if (reauth) cookieToken(o) else null
        io.execute {
            val api = Login(o, webUA)
            try {
                val st = try {
                    api.start(cookie)
                } catch (e: Login.Failure) {
                    // 凭据已经不认了（被撤销 / 过期）：重验不成，退成要一台新设备
                    // 只是连不上的话别退：那会白要一台新设备，把还有效的这份凭据换掉
                    if (cookie == null || e is Login.Offline) throw e
                    api.start(null)
                }
                if (run.cancelled) return@execute
                main.post {
                    if (login !== run) return@post
                    run.start = st
                    showLoginOverlay(run, st)
                    // 批准页里一点输入框键盘就弹起来，半屏会被顶成整屏、把上面的码盖住（真机上
                    // Edge 就是这样）。所以先替人复制好，那边直接粘贴。这不是「把码带进批准页」：
                    // 码还是要人自己粘进去、自己看清发起方再刷 passkey
                    copyCode(st.code, false)
                    openApprove(st.url)
                }
                // 码 5 分钟过期（auth.CLITTL），过了服务端会说「没有这个请求」；这里再兜一个上限，
                // 一直连不上时别无限等下去
                val deadline = System.currentTimeMillis() + 6 * 60_000
                while (!run.cancelled) {
                    Thread.sleep(2000)
                    if (run.cancelled) return@execute
                    val p = try {
                        api.poll(st)
                    } catch (e: Login.Offline) {
                        if (System.currentTimeMillis() > deadline) throw e
                        continue
                    }
                    when (p) {
                        is Login.Poll.Pending -> continue
                        is Login.Poll.Denied -> {
                            main.post { endLogin(run, "error", L("在浏览器里被拒绝了", "Declined in the browser")) }
                            return@execute
                        }
                        is Login.Poll.Approved -> {
                            main.post { approved(run, o, p.token) }
                            return@execute
                        }
                    }
                }
            } catch (e: Login.Failure) {
                main.post { endLogin(run, "error", e.message) }
            } catch (_: InterruptedException) {
            }
        }
    }

    fun cancelLogin() {
        login?.let { endLogin(it, "cancel", null) }
    }

    private fun approved(run: LoginRun, o: String, token: String?) {
        if (run.cancelled) return
        if (token == null) { // 重验：凭据没换，服务端已经续上了
            cookieToken(o)?.let { enrollAppKey(o, it) }
            return endLogin(run, "done", null)
        }
        enrollAppKey(o, token)
        // 新设备：令牌就是设备凭据本身，和配对出来的那份 cookie 认的是同一张表。
        // 属性照抄服务端的 IssueCookie（HttpOnly + SameSite=Strict + https 时 Secure），
        // 寿命给满 400 天 —— 实际有效期服务端说了算，whoami 每次还会重新下发一遍
        val secure = if (o.startsWith("https://")) "; Secure" else ""
        val cm = CookieManager.getInstance()
        cm.setCookie(o, "${Login.COOKIE}=$token; Path=/; Max-Age=${400 * 24 * 3600}; HttpOnly; SameSite=Strict$secure") {
            cm.flush()
            endLogin(run, "done", null)
            NoticeService.start(this) // 有凭据了，后台通知可以接上了
            askNotifyOnce()
        }
    }

    // ---- App key (AppKey.kt): a fingerprint instead of the browser next time ----

    /**
     * Right after an approval (the presence proof the server wants within minutes): make this device's key and
     * register it, in the background and silently. Making a key needs no fingerprint; using it does. Also where the
     * WebView can do passkeys: the App then needs none (same flow as iOS). Failing only means a passkey or the
     * browser next time, so it's logged, not shown.
     */
    private fun enrollAppKey(o: String, cookie: String) {
        if (!AppKey.available(this)) return
        val ua = webUA
        Thread {
            try {
                Login(o, ua).registerAppKey(AppKey.create(o), cookie)
            } catch (e: Exception) {
                AppKey.delete(o)
                Log.i("AppKey", "not registered: $e")
            }
        }.start()
    }

    /** The pairing page's "verify with fingerprint": challenge → BiometricPrompt → signature → the server renews this device. */
    fun enrollNow() {
        val o = origin ?: return
        cookieToken(o)?.let { enrollAppKey(o, it) }
    }

    fun verifyWithAppKey() {
        val o = origin ?: return
        val b = bridge ?: return
        val cookie = cookieToken(o)
        fun reply(state: String, msg: String?) {
            main.post { if (bridge === b) b.appKeyState(state, msg) }
        }
        if (cookie == null || !AppKey.exists(o)) return reply("error", L("这台手机上没有登记过的密钥，用浏览器批准一次", "This phone has no key yet: approve it once in the browser"))
        val api = Login(o, webUA)
        Thread {
            val c = try {
                api.appKeyChallenge(cookie)
            } catch (e: Login.Failure) {
                return@Thread reply("error", e.message)
            }
            // The host signed is the server's; it must be the one this App was pointed at
            if (!c.host.equals(Uri.parse(o).host, ignoreCase = true)) return@Thread reply("error", L("服务器报的地址和 App 里的不一致", "The server gives a different address from the one in the App"))
            main.post {
                if (bridge !== b) return@post
                AppKey.sign(this, o, c.host, c.deviceId, c.nonce) { r ->
                    when (r) {
                        is AppKey.Result.Signed -> Thread {
                            try {
                                api.verifyAppKey(c.nonce, r.der, cookie)
                                reply("done", null)
                            } catch (e: Login.Failure) {
                                reply("error", e.message)
                            }
                        }.start()
                        is AppKey.Result.Cancelled -> reply("cancel", null)
                        is AppKey.Result.Failed -> {
                            Log.i("AppKey", "sign failed: ${r.msg}")
                            // Voided (a new fingerprint enrolled): the browser approval makes a new key
                            if (r.voided) AppKey.delete(o)
                            reply("error", L("指纹验证没成（密钥可能已失效），用浏览器批准一次", "The fingerprint check failed (the key may no longer be valid): approve once in the browser"))
                        }
                    }
                }
            }
        }.start()
    }

    /** 收尾：摘掉浮层、关掉批准页、告诉页面结果。done 之后页面自己翻进去（Pairing 的 onDone） */
    private fun endLogin(run: LoginRun, state: String, msg: String?) {
        if (login !== run) return
        run.cancelled = true
        login = null
        run.overlay?.let { root.removeView(it) }
        finishActivity(REQ_APPROVE) // 批准页还开着的话一起关掉
        bridge?.loginState(state, msg)
    }

    private fun cookieToken(o: String): String? =
        CookieManager.getInstance().getCookie(o)
            ?.split(';')
            ?.map { it.trim() }
            ?.firstOrNull { it.startsWith("${Login.COOKIE}=") }
            ?.substringAfter('=')
            ?.ifEmpty { null }

    /**
     * 批准页用 Custom Tabs 开、**只占下面一部分**（partial custom tab）：人要照着上面浮层里的码
     * 往下面那页里输。必须走 startActivityForResult 才给半屏（直接 startActivity 是整屏），
     * 也正好让 [endLogin] 能用 finishActivity 把它关掉。浏览器不支持半屏时退成整屏 ——
     * 那时码要先记住，所以浮层上留着「重新打开」。
     */
    @Suppress("DEPRECATION")
    private fun openApprove(url: String) {
        val bg = getColor(R.color.bg)
        val tab = CustomTabsIntent.Builder()
            .setInitialActivityHeightPx((resources.displayMetrics.heightPixels * 0.68).toInt())
            .setDefaultColorSchemeParams(CustomTabColorSchemeParams.Builder().setToolbarColor(bg).build())
            .setShareState(CustomTabsIntent.SHARE_STATE_OFF)
            .build()
        tab.intent.data = Uri.parse(url)
        try {
            startActivityForResult(tab.intent, REQ_APPROVE)
        } catch (_: ActivityNotFoundException) {
            login?.let { endLogin(it, "error", L("这台手机上没有浏览器，打不开批准页", "No browser on this phone to open the approval page")) }
        }
    }

    private fun copyCode(code: String, toast: Boolean) {
        val cm = getSystemService(android.content.ClipboardManager::class.java)
        cm.setPrimaryClip(android.content.ClipData.newPlainText(L("Gerdr 批准码", "Gerdr approval code"), code))
        // Android 13+ 系统自己会弹「已复制」，别再叠一条
        if (toast && android.os.Build.VERSION.SDK_INT < 33) Toast.makeText(this, L("已复制", "Copied"), Toast.LENGTH_SHORT).show()
    }

    /**
     * Put an image from the page on the clipboard (Bridge `copyImage`). WebView's navigator.clipboard.write can't take
     * images: the promise never settles, so the page's long-press "copy image" did nothing and said nothing. The page
     * sends the bytes it already fetched (it is signed in; we aren't, so we couldn't fetch the URL ourselves); they go
     * to a cache file shared through our FileProvider, and the clipboard service grants readers access to that URI.
     * A fresh name per copy, so an app still holding the last clip isn't handed different bytes under the same URI.
     * [done] gets null on success or the error to show, on the main thread.
     */
    fun copyImage(base64: String, mime: String, done: (String?) -> Unit) {
        io.execute {
            val err = try {
                val bytes = android.util.Base64.decode(base64, android.util.Base64.DEFAULT)
                val dir = java.io.File(cacheDir, "clip").apply { mkdirs() }
                dir.listFiles()?.forEach { it.delete() }
                val ext = android.webkit.MimeTypeMap.getSingleton().getExtensionFromMimeType(mime) ?: "png"
                val f = java.io.File(dir, "image-${System.currentTimeMillis()}.$ext").apply { writeBytes(bytes) }
                val uri = androidx.core.content.FileProvider.getUriForFile(this, "$packageName.files", f)
                main.post {
                    val cm = getSystemService(android.content.ClipboardManager::class.java)
                    cm.setPrimaryClip(android.content.ClipData.newUri(contentResolver, "image", uri))
                    // No toast here: the page says "copied" itself. Android 13+ is meant to show its own preview,
                    // but HyperOS doesn't, and copying with no sign at all looked like it had failed (user report)
                    done(null)
                }
                null
            } catch (e: Exception) {
                e.message ?: e.toString()
            }
            if (err != null) main.post { done(err) }
        }
    }

    private fun showLoginOverlay(run: LoginRun, st: Login.Start) {
        val pad = dp(20)
        val box = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(pad, pad, pad, pad)
            // 只画底边一条线，和下面半屏的批准页分开
            background = android.graphics.drawable.LayerDrawable(
                arrayOf(look.shape(look.line, radius = 0), look.shape(look.card, radius = 0)),
            ).apply { setLayerInset(1, 0, 0, 0, dp(1).coerceAtLeast(1)) }
            isClickable = true
        }
        box.addView(look.title(if (run.reauth) L("在浏览器里验证这台设备", "Verify this device in the browser") else L("在浏览器里批准这台设备", "Approve this device in the browser")))
        box.addView(
            look.lead(
                L(
                    "在下面打开的批准页里输入这个码，看清发起方是「Android · App」，再刷一次 passkey。",
                    "Open the approval page below and enter this code there. Check that the request comes from “Android · App”, then use your passkey.",
                ),
            ),
            LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT).apply { topMargin = dp(6) },
        )
        val shown = if (st.code.length == 8) st.code.substring(0, 4) + "-" + st.code.substring(4) else st.code
        box.addView(
            look.text(shown, 28f, look.brand).apply {
                typeface = Typeface.create(Typeface.MONOSPACE, Typeface.BOLD)
                letterSpacing = 0.12f
                gravity = Gravity.CENTER
                background = look.shape(look.ctl, look.line, 8)
                setPadding(dp(12), dp(10), dp(12), dp(10))
                setOnClickListener { copyCode(shown, true) }
            },
            LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT).apply { topMargin = dp(14) },
        )
        box.addView(
            look.text(
                L("点一下码就复制；打开批准页时已经替你复制好了，在那边粘贴就行。", "Tap the code to copy it. Opening the approval page copies it too: just paste it there."),
                12f, look.muted,
            ),
            LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT).apply { topMargin = dp(6) },
        )
        val row = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL }
        val reopen = look.button(L("打开批准页", "Open the approval page"), primary = true)
        val cancel = look.button(L("取消", "Cancel"), primary = false)
        row.addView(reopen, LinearLayout.LayoutParams(0, WRAP_CONTENT, 1f))
        row.addView(cancel, LinearLayout.LayoutParams(0, WRAP_CONTENT, 1f).apply { marginStart = dp(8) })
        box.addView(row, LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT).apply { topMargin = dp(14) })
        reopen.setOnClickListener { openApprove(st.url) }
        cancel.setOnClickListener { endLogin(run, "cancel", null) }
        // 只占上面一条，下面留给半屏的批准页
        root.addView(box, FrameLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT, Gravity.TOP))
        run.overlay = box
    }

    // ---- 桥调过来的 ----

    /**
     * 音量键当 ↑ / ↓ 用（设置里能关，默认开）：手机竖屏上翻 agent 的选择框、翻历史，
     * 不用去够快捷键条上那个方向组。
     *
     * 只在**页面接上桥之后**拦（`bridge.ready`）：填地址那一屏、登录浮层、连不上的错误页上
     * 页面没在听，拦下来就是「音量键按了没反应、音量也调不了」。抬起那一下也要吃掉，
     * 不然系统照样弹音量条。按住不放靠系统自己的连发（`repeatCount > 0`），节流在页面那边做
     * （跟着「方向键连发速度」那一档）。
     */
    override fun dispatchKeyEvent(e: KeyEvent): Boolean {
        val up = e.keyCode == KeyEvent.KEYCODE_VOLUME_UP
        if (up || e.keyCode == KeyEvent.KEYCODE_VOLUME_DOWN) {
            val b = bridge
            // Playing a video / audio (inline or fullscreen), or nothing in the page to move through: volume again
            if (b != null && b.ready && volumeKeys() && video == null && !b.mediaPlaying && b.arrows != false) {
                if (e.action == KeyEvent.ACTION_DOWN) b.key(if (up) "up" else "down", e.repeatCount > 0)
                return true
            }
        }
        return super.dispatchKeyEvent(e)
    }

    fun volumeKeys() = getSharedPreferences("keys", MODE_PRIVATE).getBoolean("volume", true)

    fun setVolumeKeys(on: Boolean) {
        getSharedPreferences("keys", MODE_PRIVATE).edit().putBoolean("volume", on).apply()
    }


    private fun back() {
        if (addressSetup != null && web != null) return showSetup()
        // A fullscreen video is on top of the page: back leaves it first, like in a browser
        if (video != null) return chrome.onHideCustomView()
        val b = bridge
        if (b == null || !b.ready) return fallbackBack()
        b.askBack { handled -> if (!handled) fallbackBack() }
    }

    /** 页面没东西可收：退到后台（不 finish —— 那会把 WebView 连同终端一起销毁） */
    private fun fallbackBack() {
        moveTaskToBack(true)
    }

    /** What the page asked for through the bridge; a fullscreen video hides the bars regardless, and leaving it restores this */
    private var pageFullscreen = false
    private var pageLight: Boolean? = null

    fun setFullscreen(on: Boolean) {
        pageFullscreen = on
        applyBars()
    }

    private fun applyBars() {
        if (addressSetup == null && (pageFullscreen || video != null)) {
            bars.systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
            bars.hide(WindowInsetsCompat.Type.systemBars())
        } else {
            bars.show(WindowInsetsCompat.Type.systemBars())
        }
    }

    /** 页面换了明暗 / 主题：系统栏那一条的底色和图标深浅跟着走，不然亮色主题顶上一条黑 */
    fun applyTheme(bg: String, light: Boolean) {
        val c = Css.color(bg) ?: return
        pageLight = light
        root.setBackgroundColor(c)
        window.setBackgroundDrawable(ColorDrawable(c))
        bars.isAppearanceLightStatusBars = light
        bars.isAppearanceLightNavigationBars = light
    }

    /**
     * A download the page started (the file viewer's / lightbox's download button, or a PDF the WebView can't show).
     * Done in the App (DownloadService) rather than handed to the browser: files live behind the device cookie, which
     * only this WebView has, so the browser just gets 401. The cookie is copied onto the request, and only for our
     * own server; anything else still goes to the browser. Not DownloadManager either: it dials the name itself, so
     * it always took the relay even with the page on a direct route, and couldn't reach a pinned server at all;
     * DownloadService goes through LanRoute like the page.
     */
    private fun download(url: String, ua: String?, disposition: String?, mime: String?) {
        val u = Uri.parse(url)
        if (u.scheme != "http" && u.scheme != "https") {
            Toast.makeText(this, L("这个文件没法下载", "This file can't be downloaded"), Toast.LENGTH_SHORT).show()
            return
        }
        if (Server.origin(u) != origin) return openExternal(url)
        val name = fileName(url, disposition, mime)
        try {
            DownloadService.start(
                this, url, name, mime, ua?.takeIf { it.isNotEmpty() } ?: webUA, CookieManager.getInstance().getCookie(url),
            )
            Toast.makeText(this, getString(R.string.download_started, name), Toast.LENGTH_SHORT).show()
        } catch (e: Exception) {
            Toast.makeText(this, getString(R.string.download_failed, e.message ?: ""), Toast.LENGTH_LONG).show()
        }
    }

    /**
     * The server names the file in `filename*=utf-8''…` when it isn't plain ASCII (Go's mime.FormatMediaType), which
     * URLUtil.guessFileName doesn't read, so Chinese names would come out as "downloadfile.bin". Read that first.
     */
    private fun fileName(url: String, disposition: String?, mime: String?): String {
        val ext = disposition?.let { Regex("""filename\*\s*=\s*(?i:utf-8)''([^;]+)""").find(it) }?.groupValues?.get(1)
        val name = ext?.let { runCatching { Uri.decode(it.trim()) }.getOrNull() }
            ?: URLUtil.guessFileName(url, disposition, mime)
        return name.replace('/', '_').ifEmpty { "download" }
    }

    /**
     * In a task of its own (NEW_TASK). Without it, a handler with the default launch mode (many system apps' link
     * handlers, a mail composer) was pushed onto our task, on top of this window. Coming back was then an in-task
     * activity close, with no recents snapshot to cover for us while holdForPage kept the window from drawing, so it
     * showed black for a moment. As its own task, returning is a task switch, like coming back from recents.
     */
    fun openExternal(url: String) {
        val u = Uri.parse(url)
        if (u.scheme != "http" && u.scheme != "https" && u.scheme != "mailto") return
        try {
            startActivity(
                Intent(Intent.ACTION_VIEW, u).addCategory(Intent.CATEGORY_BROWSABLE).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
            )
        } catch (_: ActivityNotFoundException) {
            Toast.makeText(this, L("没有能打开这个链接的应用", "No app here can open this link"), Toast.LENGTH_SHORT).show()
        }
    }

    // ---- 小工具 ----

    private val look by lazy { Look(this) }

    private fun dp(v: Int) = look.dp(v)

    // ---- 后台通知（NoticeService）----

    /** The page's mic request waiting on Android's RECORD_AUDIO dialog (onPermissionRequest). */
    private var micRequest: PermissionRequest? = null
    private val askMic = registerForActivityResult(ActivityResultContracts.RequestPermission()) { ok ->
        val r = micRequest ?: return@registerForActivityResult
        micRequest = null
        if (ok) r.grant(r.resources) else r.deny()
    }

    private val askNotify = registerForActivityResult(ActivityResultContracts.RequestPermission()) {
        bridge?.notifyState(notifyState())
    }

    /** 设置里那几个按钮：开关 / 允许后台运行 / 试一下 / 问状态 */
    fun notifyOp(op: String, on: Boolean) {
        when (op) {
            "set" -> {
                NoticeService.setEnabled(this, on)
                // 打开时顺手要通知权限（Android 13+ 要运行时申请；这一下是人点的，合规）
                if (on && !NoticeService.canNotify(this) && android.os.Build.VERSION.SDK_INT >= 33) {
                    askNotify.launch(android.Manifest.permission.POST_NOTIFICATIONS)
                }
            }
            "battery" -> {
                // 国产系统杀后台最狠的一层是电池优化；这个系统对话框只管这一层，
                // 「自启动 / 后台运行」那几个开关各家藏在不同地方，界面上用文字提醒
                try {
                    startActivity(
                        Intent(android.provider.Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS)
                            .setData(Uri.parse("package:$packageName")),
                    )
                } catch (_: ActivityNotFoundException) {
                    startActivity(Intent(android.provider.Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS))
                }
            }
            "test" -> {
                if (!NoticeService.canNotify(this) && android.os.Build.VERSION.SDK_INT >= 33) {
                    askNotify.launch(android.Manifest.permission.POST_NOTIFICATIONS)
                } else {
                    NoticeService.test(this)
                }
            }
        }
        bridge?.notifyState(notifyState())
    }

    fun notifyState(): org.json.JSONObject {
        val pm = getSystemService(android.os.PowerManager::class.java)
        return org.json.JSONObject()
            .put("t", "notify")
            .put("on", NoticeService.enabled(this))
            .put("perm", NoticeService.canNotify(this))
            .put("battery", pm.isIgnoringBatteryOptimizations(packageName))
    }

    companion object {
        private const val REQ_APPROVE = 41
        private const val ACTION_CHOOSE_SERVER = "io.github.zbysir.gerdr.CHOOSE_SERVER"

        /** Windows in front (several with split screen / more windows; onPause and onResume of two windows interleave) */
        private val resumed = java.util.concurrent.atomic.AtomicInteger()

        /** App 在不在前台。在的话后台服务不弹系统通知 —— 网页自己有提示卡和红点，再弹一条是噪音 */
        val visible get() = resumed.get() > 0
    }
}
