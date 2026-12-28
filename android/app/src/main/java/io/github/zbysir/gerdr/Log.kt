package io.github.zbysir.gerdr

import android.content.Context
import android.os.Process
import android.util.Base64
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.FileOutputStream
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.concurrent.Executors
import java.util.zip.GZIPOutputStream

/**
 * The App's log: logcat as ever, and a file of its own. Named as android.util.Log, which it stands in for in this
 * package, so a new call can't miss the file by accident.
 *
 * Why a file: logcat is shared by the whole phone, and MIUI's system services fill it. Ten minutes after a page that
 * wouldn't load, every line the App had written about it was gone. Two files of 2 MB hold weeks of this.
 *
 * The page can send it to the computer (Settings → General, "Send log": [packed]). Or `adb pull /sdcard/Android/data/io.github.zbysir.gerdr/files/logs` (no root, release builds too; other
 * Apps can't). It holds host names, addresses and device ids, no page content, cookies or pairing codes: keep it so.
 */
object Log {
    private const val MAX = 2L * 1024 * 1024
    private val worker = Executors.newSingleThreadExecutor()
    private var dir: File? = null // on worker, as the rest
    private var out: FileOutputStream? = null
    private var size = 0L
    private val time = SimpleDateFormat("MM-dd HH:mm:ss.SSS", Locale.US)

    @Volatile private var started = false

    /** Before anything worth logging; lines from before it are in logcat only. */
    @Synchronized fun init(ctx: Context) {
        if (started) return
        started = true
        val app = ctx.applicationContext
        worker.execute { dir = runCatching { app.getExternalFilesDir("logs") }.getOrNull() }
        gconnect.Gconnect.setLogger { file('I', "GoLog", it) } // Go's log: logcat too, by gomobile
        val v = runCatching { app.packageManager.getPackageInfo(app.packageName, 0).versionName }.getOrNull()
        i("App", "process ${Process.myPid()} started, version $v")
    }

    fun d(tag: String, msg: String) { android.util.Log.d(tag, msg); file('D', tag, msg) }
    fun i(tag: String, msg: String) { android.util.Log.i(tag, msg); file('I', tag, msg) }
    fun w(tag: String, msg: String, e: Throwable? = null) {
        android.util.Log.w(tag, msg, e)
        file('W', tag, if (e == null) msg else "$msg: $e")
    }

    /**
     * Both files, older first, gzipped and in base64, for the page to send to the computer (Bridge `log`). On the
     * worker, so what was logged just before is in it. [done] is called there too: null and why when it can't be read.
     */
    fun packed(done: (String?, String?) -> Unit) = worker.execute {
        val r = runCatching {
            val d = dir ?: error("no storage")
            val buf = ByteArrayOutputStream()
            GZIPOutputStream(buf).use { z ->
                for (n in arrayOf("app.1.log", "app.log")) File(d, n).takeIf { it.exists() }?.inputStream()?.use { it.copyTo(z) }
            }
            Base64.encodeToString(buf.toByteArray(), Base64.NO_WRAP)
        }
        done(r.getOrNull(), r.exceptionOrNull()?.let { it.message ?: it.toString() })
    }

    private fun file(level: Char, tag: String, msg: String) {
        if (!started) return
        val at = Date()
        worker.execute {
            try {
                val d = dir ?: return@execute
                val f = File(d, "app.log")
                if (out == null) { size = f.length(); out = FileOutputStream(f, true) }
                val line = "${time.format(at)} $level/$tag: ${msg.trimEnd()}\n".toByteArray()
                out!!.write(line)
                size += line.size
                if (size > MAX) {
                    out!!.close()
                    out = null
                    f.renameTo(File(d, "app.1.log"))
                }
            } catch (e: Exception) { // a full disk, the storage unmounted: never the App's problem
                out = null
            }
        }
    }
}
