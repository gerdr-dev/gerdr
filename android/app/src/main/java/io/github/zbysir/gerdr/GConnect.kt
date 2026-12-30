package io.github.zbysir.gerdr

import android.content.Context
import android.os.Build
import org.json.JSONObject
import java.io.File
import java.util.concurrent.Executors

/**
 * Gerdr Connect on the phone (docs/dev/CONNECT.md "Phones"): the Go library from mobile/gconnect (gomobile, the
 * `gconnect` package in libs/gconnect.aar) signs this phone in with Google, lists the account's computers, pairs
 * with one by the code on its screen and carries connections to it through NAT hole punching or the TURN relay.
 *
 * After pairing a computer is an ordinary pinned server (Pinned.kt) whose pin also names its Connect device; LanRoute
 * sends the WebView's connections there through [forward]'s local port when no direct address answers. The WebView's
 * own TLS, pinned to the computer's certificate, goes end to end: this only moves bytes.
 *
 * One node per process (MainActivity and NoticeService share it), started lazily, identity in files/connect.
 */
object GConnect {
    private const val TAG = "GConnect"
    @Volatile private var node: gconnect.Node? = null
    /** Sign-in / pairing run here: the Go calls block (the browser round trip, the PAKE through the mailbox) */
    val worker = Executors.newCachedThreadPool()

    @Synchronized
    fun node(ctx: Context): gconnect.Node {
        node?.let { return it }
        val dir = File(ctx.applicationContext.filesDir, "connect").apply { mkdirs() }
        val name = Build.MODEL?.takeIf { it.isNotBlank() } ?: "Android"
        // Debug builds only: files/connect-server names another control plane (a local one for the emulator,
        // `adb shell run-as … sh -c 'echo http://10.0.2.2:7910 > files/connect-server'`)
        val server = if (!BuildInfo.debuggable(ctx)) "" else
            runCatching { File(ctx.applicationContext.filesDir, "connect-server").readText().trim() }.getOrDefault("")
        val n = gconnect.Gconnect.newNode(dir.path, server, name)
        n.setPathListener { LanRoute.changed() }
        try {
            n.start()
        } catch (e: Exception) {
            Log.w(TAG, "start: ${e.message}")
        }
        node = n
        return n
    }

    /** Started already (signed in and a window or the notice service asked for it): for LanRoute's proxy threads */
    fun started(): gconnect.Node? = node

    fun status(ctx: Context): JSONObject = runCatching { JSONObject(node(ctx).status()) }.getOrDefault(JSONObject())

    /**
     * A local port carrying connections to [device], or null when Connect can't reach it within [timeoutMs] (not
     * signed in, the computer offline, nothing gets through). Called on the proxy's thread, so it may block.
     */
    fun forward(device: String, timeoutMs: Long): Int? {
        val n = node ?: return null
        return try {
            n.reach(device, timeoutMs)
            n.forward(device).toInt()
        } catch (e: Exception) {
            Log.i(TAG, "can't reach $device: ${e.message}")
            null
        }
    }

    fun path(device: String): String = runCatching { node?.path(device) }.getOrNull().orEmpty()

    /** Called on system network changes (Wi-Fi / cellular) so a half-open control-plane socket reconnects right away. */
    fun networkChanged() {
        runCatching { node?.networkChanged() }
    }
}
