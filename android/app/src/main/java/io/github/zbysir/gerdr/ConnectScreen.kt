package io.github.zbysir.gerdr

import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.Intent
import android.graphics.Typeface
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.text.Editable
import android.text.InputFilter
import android.text.InputType
import android.text.TextWatcher
import android.view.Gravity
import android.view.View
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.view.inputmethod.EditorInfo
import android.widget.LinearLayout
import androidx.browser.customtabs.CustomTabColorSchemeParams
import androidx.browser.customtabs.CustomTabsIntent
import org.json.JSONObject

/**
 * The "Gerdr Connect" card on the Add server screen (docs/dev/CONNECT.md "Phones"): sign this phone in with Google,
 * list the account's computers, pair with one by the 8-digit code its screen shows (Settings → Remote access →
 * Gerdr Connect → Show a pairing code). Pairing ends in the computer's phone pairing link, which [onLink] takes like
 * a scanned QR code; after that the computer is an ordinary pinned server reached through Connect.
 *
 * Signing in goes through a Custom Tab, not the WebView: Google refuses embedded browsers. The tab comes back to a
 * loopback port the Go node listens on, then this brings the App to the front again.
 */
class ConnectScreen(
    private val act: Activity,
    private val look: Look,
    private val onLink: (String) -> Unit,
    private val onBack: () -> Unit,
) {
    val view = LinearLayout(act).apply { orientation = LinearLayout.VERTICAL }
    private val ui = Handler(Looper.getMainLooper())
    private var shown = true
    private var signingIn = false
    private var openDevice: String? = null
    private var busy = false
    private var error = ""
    private var last = ""

    private fun dp(v: Int) = look.dp(v)
    private fun s(id: Int, vararg a: Any) = act.getString(id, *a)

    private val poll = object : Runnable {
        override fun run() {
            if (!shown) return
            GConnect.worker.execute {
                val st = GConnect.status(act).toString()
                ui.post { if (shown && st != last && !typing()) { last = st; render() } }
            }
            ui.postDelayed(this, 2_000)
        }
    }

    init {
        render()
        poll.run()
    }

    fun close() {
        shown = false
        ui.removeCallbacks(poll)
    }

    /** Don't rebuild the card under someone typing a code (the input would lose its text and focus) */
    private fun typing() = openDevice != null

    private fun render() {
        view.removeAllViews()
        val st = runCatching { JSONObject(last) }.getOrDefault(JSONObject())
        add(look.title(s(R.string.connect_title)), 0)
        add(look.lead(s(R.string.connect_help)), 6)
        if (!st.optBoolean("signedIn")) {
            if (signingIn) {
                add(look.lead(s(R.string.connect_signing_in)), 16)
                add(look.button(s(android.R.string.cancel), primary = false).apply {
                    setOnClickListener {
                        signingIn = false
                        GConnect.worker.execute { runCatching { GConnect.node(act).loginCancel() } }
                        render()
                    }
                }, 8)
            } else {
                add(look.button(s(R.string.connect_sign_in), primary = true).apply { setOnClickListener { signIn() } }, 16)
            }
        } else {
            val online = st.optBoolean("connected")
            add(look.text("${st.optString("email")} · ${s(if (online) R.string.connect_online else R.string.connect_offline)}", 13f, look.muted), 12)
            val devices = st.optJSONArray("devices")
            val hosts = (0 until (devices?.length() ?: 0)).mapNotNull { devices?.optJSONObject(it) }
                .filter { it.optString("kind") == "host" }
            if (hosts.isEmpty()) add(look.lead(s(R.string.connect_no_computers)), 12)
            for (d in hosts) row(d)
            add(look.button(s(R.string.connect_sign_out), primary = false).apply {
                setOnClickListener {
                    GConnect.worker.execute {
                        runCatching { GConnect.node(act).logout(true) }
                        ui.post { last = ""; render() }
                    }
                }
            }, 16)
        }
        if (error.isNotEmpty()) add(look.text(error, 13f, look.bad), 8)
        add(look.button(s(R.string.connect_back), primary = false).apply { setOnClickListener { onBack() } }, 8)
    }

    /** One computer: tap to open the code box under it */
    private fun row(d: JSONObject) {
        val id = d.optString("id")
        val on = d.optBoolean("online")
        val label = d.optString("name") + "  ·  " + s(if (on) R.string.connect_online else R.string.connect_offline)
        add(look.button(label, primary = false, selected = openDevice == id).apply {
            gravity = Gravity.START or Gravity.CENTER_VERTICAL
            minimumHeight = dp(48)
            isEnabled = on && !busy
            alpha = if (on) 1f else 0.5f
            setOnClickListener {
                openDevice = if (openDevice == id) null else id
                error = ""
                render()
            }
        }, 8)
        if (openDevice != id) return
        val code = look.input(s(R.string.connect_code_hint)).apply {
            inputType = InputType.TYPE_CLASS_NUMBER
            imeOptions = EditorInfo.IME_ACTION_GO
            setSingleLine()
            filters = arrayOf(InputFilter.LengthFilter(8))
            textSize = 14f
            letterSpacing = 0f
            gravity = Gravity.CENTER
            addTextChangedListener(object : TextWatcher {
                override fun beforeTextChanged(s: CharSequence?, start: Int, count: Int, after: Int) {}
                override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) {}
                override fun afterTextChanged(s: Editable?) {
                    val empty = s.isNullOrEmpty()
                    textSize = if (empty) 14f else 20f
                    letterSpacing = if (empty) 0f else 0.3f
                    typeface = if (empty) Typeface.DEFAULT else Typeface.MONOSPACE
                }
            })
        }
        add(code, 8)
        add(look.lead(s(R.string.connect_code_where, d.optString("name"))), 6)
        val go = look.button(s(if (busy) R.string.connect_pairing else R.string.servers_connect), primary = true).apply { isEnabled = !busy }
        val submit = submit@{
            val digits = code.text.toString().filter(Char::isDigit)
            // 6: a computer on an older Gerdr shows that many (internal/connectpair: LegacyCodeLen)
            if ((digits.length != 8 && digits.length != 6) || busy) return@submit
            busy = true
            error = ""
            go.text = s(R.string.connect_pairing)
            go.isEnabled = false
            GConnect.worker.execute {
                val r = runCatching { GConnect.node(act).pair(id, digits, 30_000) }
                ui.post {
                    busy = false
                    r.onSuccess { link -> openDevice = null; onLink(link) }
                    r.onFailure { e -> error = e.message ?: e.toString(); render() }
                }
            }
        }
        go.setOnClickListener { submit() }
        code.setOnEditorActionListener { _, a, _ -> if (a == EditorInfo.IME_ACTION_GO) { submit(); true } else false }
        add(go, 8)
        code.requestFocus()
    }

    private fun signIn() {
        signingIn = true
        error = ""
        render()
        GConnect.worker.execute {
            val n = GConnect.node(act)
            val url = runCatching { n.loginStart() }
            url.onFailure { e -> ui.post { signingIn = false; error = e.message ?: e.toString(); render() } }
            val u = url.getOrNull() ?: return@execute
            ui.post { openTab(u) }
            val done = runCatching { n.loginWait(15 * 60_000) }
            ui.post {
                signingIn = false
                done.onFailure { e -> if (shown) error = e.message ?: e.toString() }
                last = ""
                render()
                // Back from the browser tab to this screen
                if (done.isSuccess) act.startActivity(Intent(act, act.javaClass).addFlags(Intent.FLAG_ACTIVITY_REORDER_TO_FRONT))
            }
            GConnect.worker.execute {
                val st = GConnect.status(act).toString()
                ui.post { last = st; render() }
            }
        }
    }

    private fun openTab(url: String) {
        val tab = CustomTabsIntent.Builder()
            .setDefaultColorSchemeParams(CustomTabColorSchemeParams.Builder().setToolbarColor(look.bg).build())
            .setShareState(CustomTabsIntent.SHARE_STATE_OFF)
            .build()
        try {
            tab.launchUrl(act, Uri.parse(url))
        } catch (_: ActivityNotFoundException) {
            signingIn = false
            error = s(R.string.connect_no_browser)
            render()
        }
    }

    private fun add(v: View, top: Int) = view.addView(v, LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT).apply { topMargin = dp(top) })
}
