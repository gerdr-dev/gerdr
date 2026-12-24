package io.github.zbysir.gerdr

import android.content.Context
import android.net.Uri
import android.os.SystemClock
import android.webkit.CookieManager
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import okhttp3.Cache
import okhttp3.CacheControl
import okhttp3.Call
import okhttp3.Callback
import okhttp3.ConnectionPool
import okhttp3.Headers
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Request
import okhttp3.Response
import java.io.ByteArrayInputStream
import java.io.File
import java.io.IOException
import java.io.InputStream
import java.util.concurrent.CompletableFuture
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.ExecutionException
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.TimeoutException
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger

/**
 * The page's code files on a pinned server (Pinned.kt), downloaded and kept by the App instead of the WebView.
 *
 * Why: Chromium never stores a response whose certificate had an error, and a pinned server's always has one (it is
 * self-signed; onReceivedSslError waves it through). So the `immutable` the server sends counts for nothing there, and
 * every page load fetched all ~350 modules again, each new connection failing its first handshake before it is let
 * through: 10 to 30 s through a relay, depending on the network. A server with a real certificate doesn't come here, the WebView's cache works.
 *
 * Only addresses that name one content for good are taken (a version or a bundle's key is in them), so nothing here
 * can go stale. The page itself, the API and everything else stay the WebView's.
 */
object UiCache {
    private const val TAG = "UiCache"
    private const val SIZE = 64L * 1024 * 1024 // a build is about 2 MB compressed; the oldest files go first

    /** One client per server: its own trust (the pin) and its own queue. The disk cache under them is shared. */
    private class Site(val fp: String, @Volatile var http: OkHttpClient) {
        /** When something last came in over [http] (elapsedRealtime: it goes on while the phone sleeps) */
        @Volatile var heard = 0L
        /** Requests under way to the computer (the dispatcher's own count has the reads from disk in it) */
        val asking = AtomicInteger()
    }

    private val sites = ConcurrentHashMap<String, Site>()
    private var cache: Cache? = null
    private val disk = Executors.newFixedThreadPool(4)

    /** After a failed download, leave the loading to the WebView until then, so a fault here can't keep the UI out */
    @Volatile private var offUntil = 0L

    /** Downloads under way, so a file the WebView asks for joins the one [fetchAll] already started */
    private val coming = ConcurrentHashMap<String, CompletableFuture<ByteArray>>()
    /** [fetchAll] ran for this page; the next one starts over. A module missing later isn't in the page's list anyway */
    private val listed = AtomicBoolean()
    private val downloads = AtomicInteger() // for the log line

    /**
     * For WebViewClient.shouldInterceptRequest; null = the WebView loads it. It answers at once, with a stream that
     * blocks where it is read. The price is saying 200 before knowing; anything else becomes a read error, which the
     * page handles like any script that failed to load (uisite's bootRetryScript).
     *
     * That alone is only good for files on disk: the WebView makes these calls and reads on a few threads (3 files at a
     * time measured on a phone), so with a build to download it asked for three files, waited, asked for three more,
     * and took longer than without any of this. Hence [fetchAll] on the first file missing.
     */
    fun intercept(ctx: Context, origin: String?, req: WebResourceRequest): WebResourceResponse? {
        val u = req.url
        if (req.isForMainFrame) listed.set(false)
        if (req.method != "GET" || req.isForMainFrame || origin == null || Server.origin(u) != origin) return null
        val mime = mimeOf(u) ?: return null
        if (req.requestHeaders.keys.any { it.equals("Range", ignoreCase = true) }) return null
        val pin = Pinned.forOrigin(origin) ?: return null
        if (SystemClock.elapsedRealtime() < offUntil) return null
        val site = site(ctx.applicationContext, origin, pin.fp)
        // Read the cookie here and not where the request is made: CookieManager needs one of the WebView's threads, and
        // those are all waiting for files by then, which would wait for the cookie (every load hung on this once)
        val who = Headers.Builder().apply {
            req.requestHeaders.entries.firstOrNull { it.key.equals("User-Agent", ignoreCase = true) }?.let { set("User-Agent", it.value) }
            CookieManager.getInstance().getCookie(origin)?.let { set("Cookie", it) }
        }.build()
        val body = get(site, u.toString(), who) { fetchAll(site, origin, who) }
        return WebResourceResponse(mime, "utf-8", 200, "OK", mapOf("X-Content-Type-Options" to "nosniff"), Later(u.path, body))
    }

    /** A file from disk, else from the computer; [missing] runs in the second case */
    private fun get(site: Site, url: String, who: Headers, missing: () -> Unit = {}): CompletableFuture<ByteArray> {
        val body = CompletableFuture<ByteArray>()
        coming.putIfAbsent(url, body)?.let { return it }
        body.whenComplete { _, _ -> coming.remove(url, body) }
        disk.execute {
            val r = request(url, who)
            val kept = fromDisk(site, r)
            if (kept != null) body.complete(kept) else {
                download(site, r, body, retry = true)
                missing()
            }
        }
        return body
    }

    /**
     * Go on with new connections. An open one can be dead without a sign: the App frozen in the background (MIUI does
     * within seconds), a mobile network that forgot it meanwhile, another network. OkHttp hands it out all the same,
     * and gives it to the retry as well, since nothing tells it the connection is at fault. The first page load after a
     * night in the background spun until the App was killed: 30 s for every file, twice, and then all of them failed.
     */
    private fun renew(site: Site, old: OkHttpClient, why: String) = synchronized(site) {
        if (site.http !== old) return // someone else did
        site.http = old.newBuilder().connectionPool(ConnectionPool()).build()
        // Elsewhere, since [distrust] runs on the main thread (onResume): closing a TLS connection writes to it, and
        // Android answers network use there with NetworkOnMainThreadException, so the App crashed on coming back
        disk.execute { old.connectionPool.evictAll() }
        Log.i(TAG, "new connections: $why")
    }

    /** Back in front after a while: what is still on its way over the old connections starts again on new ones */
    fun distrust() {
        for (site in sites.values) {
            val old = site.http
            if (old.connectionPool.connectionCount() == 0) continue
            renew(site, old, "back in front")
            disk.execute { old.dispatcher.cancelAll() } // each call's onFailure asks again
        }
    }

    private fun request(url: String, who: Headers) = Request.Builder().url(url).headers(who).build()

    /**
     * Get every file the page is going to ask for, all at once: the page lists them (its modulepreload links), so read
     * it a second time for that list. Only when a file was missing, so a page whose files are all here costs nothing.
     */
    private fun fetchAll(site: Site, origin: String, who: Headers, retry: Boolean = true) {
        if (retry && !listed.compareAndSet(false, true)) return
        val t0 = SystemClock.elapsedRealtime()
        val n0 = downloads.get()
        val http = client(site)
        site.asking.incrementAndGet()
        http.newCall(request("$origin/", who)).enqueue(object : Callback {
            override fun onResponse(call: Call, response: Response) {
                val page = try {
                    response.use { if (it.code == 200) it.body!!.string() else "" }
                } catch (e: IOException) {
                    return onFailure(call, e)
                }
                site.asking.decrementAndGet()
                val urls = PRELOAD.findAll(page).map { origin + it.groupValues[1].replace("&amp;", "&") }
                    .filter { mimeOf(Uri.parse(it)) != null }.distinct().toList()
                CompletableFuture.allOf(*urls.map { get(site, it, who) }.toTypedArray()).whenComplete { _, e ->
                    Log.i(TAG, "UI files: ${urls.size} listed, ${downloads.get() - n0} downloaded in ${SystemClock.elapsedRealtime() - t0} ms" +
                        (e?.let { ", some failed: $it" } ?: ""))
                }
            }

            override fun onFailure(call: Call, e: IOException) {
                site.asking.decrementAndGet()
                Log.i(TAG, "no list of the UI's files: $e")
                renew(site, http, "$e")
                if (retry) fetchAll(site, origin, who, retry = false)
            }
        })
    }

    /** What internal/uisite/html.go writes per module */
    private val PRELOAD = Regex("""<link rel="modulepreload"[^>]* href="(/[^"]+)"""")

    /** The type of a file this keeps, null for every other address (what the server marks `immutable`: internal/uisite) */
    private fun mimeOf(u: Uri): String? {
        val p = u.path ?: return null
        return when {
            p.startsWith("/_esm/~vendor/") && p.endsWith(".js") -> "text/javascript"
            u.getQueryParameter("v").isNullOrEmpty() -> null
            p.endsWith("/_ui/style.css") -> "text/css"
            p.contains("/_ui/m/") && !p.endsWith(".map") -> "text/javascript"
            else -> null
        }
    }

    @Synchronized private fun site(ctx: Context, origin: String, fp: String): Site {
        sites[origin]?.takeIf { it.fp == fp }?.let { return it }
        val c = cache ?: Cache(File(ctx.cacheDir, "ui"), SIZE).also { cache = it }
        val base = OkHttpClient.Builder()
            .cache(c)
            .connectTimeout(45, TimeUnit.SECONDS) // LanRoute may spend 35 s on reaching the computer through Connect
            .readTimeout(30, TimeUnit.SECONDS)
            // See download: with a connection up, everything goes over it at once (HTTP/2)
            .addNetworkInterceptor { chain ->
                val h2 = chain.connection()?.protocol() == Protocol.HTTP_2
                sites[origin]?.http?.dispatcher?.maxRequestsPerHost = if (h2) 64 else 6
                chain.proceed(chain.request())
            }
            .build()
        return Site(fp, Pinned.okhttp(ctx, base, origin)).also { sites[origin] = it }
    }

    private fun fromDisk(site: Site, r: Request): ByteArray? = try {
        site.http.newCall(r.newBuilder().cacheControl(CacheControl.FORCE_CACHE).build()).execute().use {
            if (it.code == 200) it.body?.bytes() else null
        }
    } catch (e: IOException) {
        null // a damaged entry is a miss
    }

    /** The client to ask with: with new connections when the ones it has have been silent for a while (renew) */
    private fun client(site: Site): OkHttpClient {
        val http = site.http
        val quiet = SystemClock.elapsedRealtime() - site.heard
        if (quiet > 5000 && site.asking.get() == 0 && http.connectionPool.connectionCount() > 0) {
            renew(site, http, "unused for ${quiet / 1000} s")
        }
        return site.http
    }

    private fun download(site: Site, r: Request, body: CompletableFuture<ByteArray>, retry: Boolean) {
        val http = client(site)
        // With no connection yet, let one request make it and the others wait: 64 at once would make 64
        if (http.connectionPool.connectionCount() == 0) http.dispatcher.maxRequestsPerHost = 1
        site.asking.incrementAndGet()
        http.newCall(r).enqueue(object : Callback {
            override fun onResponse(call: Call, response: Response) {
                val b = try {
                    response.use {
                        // The computer answered: a file of a build it no longer has (404), a device it no longer
                        // knows (401). Asking again, or through the WebView, would say the same
                        if (it.code != 200) {
                            site.asking.decrementAndGet()
                            body.completeExceptionally(IOException("HTTP ${it.code}"))
                            return
                        }
                        it.body!!.bytes()
                    }
                } catch (e: IOException) {
                    return onFailure(call, e)
                }
                site.asking.decrementAndGet()
                site.heard = SystemClock.elapsedRealtime()
                downloads.incrementAndGet()
                body.complete(b)
            }

            override fun onFailure(call: Call, e: IOException) {
                site.asking.decrementAndGet()
                // Once more, on another connection: LanRoute cuts relayed ones when a direct way opens, whatever is
                // on them, and this one may be dead (renew)
                renew(site, http, "${r.url.encodedPath}: $e")
                if (retry) return download(site, r, body, retry = false)
                standAside("${r.url.encodedPath}: $e")
                body.completeExceptionally(e)
            }
        })
    }

    private fun standAside(why: String) {
        Log.w(TAG, "$why; the WebView loads for itself for a minute")
        offUntil = SystemClock.elapsedRealtime() + 60_000
    }

    /** A file on its way: reading waits for it. available() stays 0, as the WebView takes any other number for the size. */
    private class Later(private val path: String?, private val body: CompletableFuture<ByteArray>) : InputStream() {
        private val bytes by lazy {
            val t0 = SystemClock.elapsedRealtime()
            try {
                ByteArrayInputStream(body.get(90, TimeUnit.SECONDS)).also {
                    val took = SystemClock.elapsedRealtime() - t0
                    if (took > 3000) Log.i(TAG, "the page waited $took ms for $path")
                }
            } catch (e: ExecutionException) {
                throw IOException(e.cause)
            } catch (e: TimeoutException) {
                standAside("no answer in 90 s")
                throw IOException(e)
            }
        }

        override fun read(): Int = bytes.read()
        override fun read(b: ByteArray, off: Int, len: Int): Int = bytes.read(b, off, len)
    }
}
