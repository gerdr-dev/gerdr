package io.github.zbysir.gerdr

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.os.IBinder
import android.provider.MediaStore
import android.text.format.Formatter
import android.webkit.MimeTypeMap
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import androidx.core.content.FileProvider
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.io.OutputStream
import java.net.HttpURLConnection
import java.net.InetSocketAddress
import java.net.Proxy
import java.net.URL
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicInteger

/**
 * Downloads of our own server's files (`/api/fs/raw`, `/api/blobs`), done by the App itself instead of the system's
 * DownloadManager.
 *
 * Why: DownloadManager dials the server's name on its own, so it always went over the relay, even while the page sat
 * on a direct connection (LAN, tailnet, IPv6, Gerdr Connect): a large file crawled through the relay next to a page
 * that was fast. And for a pinned server (no domain, Pinned.kt) it couldn't download at all: the name doesn't resolve
 * and the certificate is self-signed. Here the request goes through LanRoute's local proxy, the same way the WebView's
 * own connections go, so it takes whatever route the page has; a pinned server's leaf is checked against its pin
 * (Pinned.open).
 *
 * Resumed with Range (the server answers with http.ServeContent): LanRoute closes relayed connections the moment the
 * direct route comes up (closeRelay), and a network switch drops the LAN ones, so a long download is cut now and then
 * on purpose. The next attempt asks for the rest and lands on the new route, which is what we want anyway.
 *
 * A foreground service (dataSync) so a download goes on with the App in the background; one at a time, in order.
 */
class DownloadService : Service() {
    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_CANCEL) {
            cancelled = intent.getIntExtra(EXTRA_ID, -1)
            return START_NOT_STICKY
        }
        channel(this)
        val job = intent?.let { Job.from(it) }
        // Foreground first, whatever happens next: a started foreground service must call it within a few seconds
        try {
            ServiceCompat.startForeground(this, ID_ONGOING, progressNote(job?.name ?: "", 0, -1, job?.id ?: 0), fgsType())
        } catch (_: Exception) {
            // Not allowed to start in the foreground (started from the background): the download still runs while
            // the process lives
        }
        if (job == null) {
            if (pending.get() == 0) stop()
            return START_NOT_STICKY
        }
        pending.incrementAndGet()
        worker.execute {
            try {
                run(job)
            } finally {
                if (pending.decrementAndGet() == 0) ContextCompat.getMainExecutor(this).execute { if (pending.get() == 0) stop() }
            }
        }
        // Killed = the transfer died with the process; the half-written MediaStore item is pending and the system
        // removes it later. Nothing to redo by itself
        return START_NOT_STICKY
    }

    private fun stop() {
        ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
        stopSelf()
    }

    private fun run(job: Job) {
        val nm = NotificationManagerCompat.from(this)
        val out = try {
            Target.create(this, job.name, job.mime)
        } catch (e: Exception) {
            done(nm, job, null, e.message ?: e.javaClass.simpleName)
            return
        }
        var stream: OutputStream = try {
            out.open(truncate = true)
        } catch (e: Exception) {
            out.discard()
            done(nm, job, null, e.message ?: e.javaClass.simpleName)
            return
        }
        try {
            var got = 0L
            var total = -1L
            var failures = 0
            var lastNote = 0L
            val buf = ByteArray(64 * 1024)
            while (true) {
                if (cancelled == job.id) throw Cancelled()
                val c = connect(job, got)
                try {
                    val code = c.responseCode
                    when {
                        code == 416 && total >= 0 && got >= total -> break // already have it all
                        code == 206 -> {}
                        code in 200..299 -> {
                            // Range not honoured: start over rather than append the beginning a second time
                            if (got > 0) {
                                stream.close()
                                stream = out.open(truncate = true)
                                got = 0
                            }
                        }
                        // 4xx is the answer, not a dropped connection: the cookie expired, the file is gone
                        code in 400..499 -> throw Fatal(getString(R.string.download_http, code))
                        else -> throw IOException("HTTP $code")
                    }
                    if (total < 0) total = totalOf(c, got)
                    c.inputStream.use { inp ->
                        while (true) {
                            val n = inp.read(buf)
                            if (n < 0) break
                            stream.write(buf, 0, n)
                            got += n
                            failures = 0
                            if (cancelled == job.id) throw Cancelled()
                            val now = System.currentTimeMillis()
                            if (now - lastNote > 500) {
                                lastNote = now
                                notify(nm, ID_ONGOING, progressNote(job.name, got, total, job.id))
                            }
                        }
                    }
                    if (total < 0 || got >= total) break
                    throw IOException("short read")
                } catch (e: IOException) {
                    // A cut connection (route switch, flaky network): resume from what we have
                    if (++failures > MAX_RETRIES) throw e
                    Thread.sleep(minOf(1000L * failures, 5000L))
                } finally {
                    c.disconnect()
                }
            }
            stream.close()
            val uri = out.finish()
            done(nm, job, uri, null)
        } catch (e: Cancelled) {
            runCatching { stream.close() }
            out.discard()
            nm.cancel(ID_ONGOING)
        } catch (e: Exception) {
            runCatching { stream.close() }
            out.discard()
            done(nm, job, null, if (e is Fatal) e.message else (e.message ?: e.javaClass.simpleName))
        }
    }

    /** Through LanRoute's proxy, so the download takes the page's route (Pinned.open does the same plus the pin). */
    private fun connect(job: Job, from: Long): HttpURLConnection {
        val u = URL(job.url)
        val c = if (Pinned.forHost(u.host) != null) Pinned.open(job.url)
        else u.openConnection(Proxy(Proxy.Type.HTTP, InetSocketAddress("127.0.0.1", LanRoute.proxyPort()))) as HttpURLConnection
        c.connectTimeout = 15_000
        c.readTimeout = 30_000
        c.setRequestProperty("User-Agent", job.ua)
        job.cookie?.let { c.setRequestProperty("Cookie", it) }
        // Plain bytes: a gzip'd answer has no usable Content-Length and can't be resumed by offset
        c.setRequestProperty("Accept-Encoding", "identity")
        if (from > 0) c.setRequestProperty("Range", "bytes=$from-")
        return c
    }

    private fun totalOf(c: HttpURLConnection, from: Long): Long {
        if (c.responseCode == 206) {
            c.getHeaderField("Content-Range")?.substringAfterLast('/')?.toLongOrNull()?.let { return it }
        }
        val len = c.contentLengthLong
        return if (len >= 0) from + len else -1
    }

    private fun progressNote(name: String, got: Long, total: Long, id: Int) =
        NotificationCompat.Builder(this, CH_DOWNLOAD)
            .setSmallIcon(android.R.drawable.stat_sys_download)
            .setContentTitle(name.ifEmpty { getString(R.string.download_title) })
            .setContentText(
                if (total > 0) "${Formatter.formatShortFileSize(this, got)} / ${Formatter.formatShortFileSize(this, total)}"
                else Formatter.formatShortFileSize(this, got),
            )
            .setProgress(if (total > 0) 1000 else 0, if (total > 0) (got * 1000 / total).toInt() else 0, total <= 0)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setSilent(true)
            .addAction(
                0,
                getString(R.string.download_cancel),
                PendingIntent.getService(
                    this, id,
                    Intent(this, DownloadService::class.java).setAction(ACTION_CANCEL).putExtra(EXTRA_ID, id),
                    PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
                ),
            )
            .build()

    /** The result in a notification of its own (the ongoing one goes with the service); a tap opens the file. */
    private fun done(nm: NotificationManagerCompat, job: Job, uri: Uri?, error: String?) {
        val b = NotificationCompat.Builder(this, CH_DOWNLOAD)
            .setSmallIcon(if (uri != null) android.R.drawable.stat_sys_download_done else android.R.drawable.stat_notify_error)
            .setContentTitle(job.name)
            .setContentText(if (uri != null) getString(R.string.download_done) else getString(R.string.download_failed, error ?: ""))
            .setAutoCancel(true)
        if (uri != null) {
            val view = Intent(Intent.ACTION_VIEW).setDataAndType(uri, job.mime.ifEmpty { "*/*" })
                .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
            b.setContentIntent(PendingIntent.getActivity(this, job.id, view, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT))
        }
        nm.cancel(ID_ONGOING)
        notify(nm, ID_DONE_BASE + job.id, b.build())
    }

    private fun notify(nm: NotificationManagerCompat, id: Int, n: android.app.Notification) {
        try {
            nm.notify(id, n)
        } catch (_: SecurityException) {
            // Notifications not allowed: the download still happens, the file just shows up in Downloads
        }
    }

    private class Cancelled : Exception()
    private class Fatal(msg: String) : Exception(msg)

    /** Where the bytes go: the shared Downloads (MediaStore, Android 10+) or the App's own Downloads folder (9). */
    private abstract class Target {
        abstract fun open(truncate: Boolean): OutputStream
        abstract fun finish(): Uri
        abstract fun discard()

        companion object {
            fun create(ctx: Context, name: String, mime: String): Target =
                if (Build.VERSION.SDK_INT >= 29) Store(ctx, name, mime) else Files(ctx, name)
        }
    }

    /** Pending until finished, so other apps never see half a file; the system renames on a clash ("a (1).zip"). */
    private class Store(private val ctx: Context, name: String, mime: String) : Target() {
        private val uri: Uri

        init {
            val v = ContentValues().apply {
                put(MediaStore.MediaColumns.DISPLAY_NAME, name)
                if (mime.isNotEmpty()) put(MediaStore.MediaColumns.MIME_TYPE, mime)
                put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS)
                put(MediaStore.MediaColumns.IS_PENDING, 1)
            }
            uri = ctx.contentResolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, v)
                ?: throw IOException("can't create the file in Downloads")
        }

        override fun open(truncate: Boolean): OutputStream =
            ctx.contentResolver.openOutputStream(uri, if (truncate) "wt" else "wa") ?: throw IOException("can't write")

        override fun finish(): Uri {
            ctx.contentResolver.update(uri, ContentValues().apply { put(MediaStore.MediaColumns.IS_PENDING, 0) }, null, null)
            return uri
        }

        override fun discard() {
            runCatching { ctx.contentResolver.delete(uri, null, null) }
        }
    }

    /** Android 9: the shared Downloads would need WRITE_EXTERNAL_STORAGE; opened through the FileProvider. */
    private class Files(private val ctx: Context, name: String) : Target() {
        private val file: File

        init {
            val dir = ctx.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS) ?: throw IOException("no storage")
            dir.mkdirs()
            var f = File(dir, name)
            val base = name.substringBeforeLast('.', name)
            val ext = name.substringAfterLast('.', "").let { if (it.isEmpty()) "" else ".$it" }
            var i = 1
            while (f.exists()) f = File(dir, "$base (${i++})$ext")
            file = f
        }

        override fun open(truncate: Boolean): OutputStream = FileOutputStream(file, !truncate)
        override fun finish(): Uri = FileProvider.getUriForFile(ctx, "${ctx.packageName}.files", file)
        override fun discard() {
            file.delete()
        }
    }

    private class Job(val id: Int, val url: String, val name: String, val mime: String, val ua: String, val cookie: String?) {
        companion object {
            fun from(i: Intent): Job? {
                val url = i.getStringExtra(EXTRA_URL) ?: return null
                return Job(
                    i.getIntExtra(EXTRA_ID, 0), url, i.getStringExtra(EXTRA_NAME) ?: "download",
                    i.getStringExtra(EXTRA_MIME) ?: "", i.getStringExtra(EXTRA_UA) ?: "", i.getStringExtra(EXTRA_COOKIE),
                )
            }
        }
    }

    companion object {
        private const val CH_DOWNLOAD = "download"
        private const val ID_ONGOING = 5
        private const val ID_DONE_BASE = 10_000
        private const val MAX_RETRIES = 8
        private const val ACTION_CANCEL = "io.github.zbysir.gerdr.DOWNLOAD_CANCEL"
        private const val EXTRA_ID = "id"
        private const val EXTRA_URL = "url"
        private const val EXTRA_NAME = "name"
        private const val EXTRA_MIME = "mime"
        private const val EXTRA_UA = "ua"
        private const val EXTRA_COOKIE = "cookie"

        private val worker = Executors.newSingleThreadExecutor()
        private val pending = AtomicInteger()
        private val ids = AtomicInteger((System.currentTimeMillis() / 1000 % 100_000).toInt())
        @Volatile private var cancelled = -1

        /** Queue a download; [cookie] is the WebView's for this origin (the device cookie the server checks). */
        fun start(ctx: Context, url: String, name: String, mime: String?, ua: String, cookie: String?) {
            val m = mime?.takeIf { it.isNotEmpty() && it != "application/octet-stream" }
                ?: MimeTypeMap.getSingleton().getMimeTypeFromExtension(name.substringAfterLast('.', "").lowercase())
                ?: mime ?: ""
            val i = Intent(ctx, DownloadService::class.java)
                .putExtra(EXTRA_ID, ids.incrementAndGet())
                .putExtra(EXTRA_URL, url)
                .putExtra(EXTRA_NAME, name)
                .putExtra(EXTRA_MIME, m)
                .putExtra(EXTRA_UA, ua)
                .putExtra(EXTRA_COOKIE, cookie)
            ContextCompat.startForegroundService(ctx, i)
        }

        private fun fgsType() = if (Build.VERSION.SDK_INT >= 29) ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC else 0

        private fun channel(ctx: Context) {
            ctx.getSystemService(NotificationManager::class.java).createNotificationChannel(
                NotificationChannel(CH_DOWNLOAD, ctx.getString(R.string.download_channel), NotificationManager.IMPORTANCE_LOW).apply {
                    setShowBadge(false)
                },
            )
        }
    }
}
