package io.github.zbysir.gerdr

import android.content.ContentResolver
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.provider.OpenableColumns
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import androidx.core.content.IntentCompat
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayInputStream
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap

/**
 * What other apps gave Gerdr: "Share → Gerdr" (ACTION_SEND / SEND_MULTIPLE) and "Open with Gerdr" (ACTION_VIEW on a
 * content uri). The page is told what came (Bridge `share`: names and sizes), asks the person which conversation it is
 * for, and only then reads the bytes and uploads them like a picked file (ui lib/share.ts).
 *
 * The bytes don't go over the bridge, whose messages are strings: a 200 MB book as base64 would be held several times
 * over. The page fetches `/_shared/<id>` on its own origin, which never leaves the phone: shouldInterceptRequest
 * answers it with the uri's stream. The id is random, and only what the person sent here has one.
 *
 * Kept until the page says it is done with them, so a share that starts the App (the page takes seconds, or has to be
 * paired first) or meets a reload isn't lost. The right to read the uris lasts as long as the Activity does.
 */
class SharedFiles(private val ctx: Context) {
    private class Item(val uri: Uri, val name: String, val size: Long, val mime: String)

    // Read on the WebView's threads (intercept); insertion order doesn't matter to it, so the order is kept apart
    private val items = ConcurrentHashMap<String, Item>()
    private val order = mutableListOf<String>()
    private var text = ""

    /** Everything a share holds, still to be looked up ([read]) */
    class Incoming(val uris: List<Uri>, val text: String, val mime: String?)

    /** Name and size of each uri. Asks the other app, which may be slow: not on the main thread. */
    fun read(inc: Incoming): () -> Unit {
        val got = inc.uris.map { u ->
            var name = ""
            var size = -1L
            try {
                ctx.contentResolver.query(u, arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE), null, null, null)?.use { c ->
                    if (c.moveToFirst()) {
                        name = c.getColumnIndex(OpenableColumns.DISPLAY_NAME).takeIf { it >= 0 }?.let(c::getString).orEmpty()
                        size = c.getColumnIndex(OpenableColumns.SIZE).takeIf { it >= 0 && !c.isNull(it) }?.let(c::getLong) ?: -1
                    }
                }
            } catch (e: Exception) {
                Log.w("Share", "no name for a shared file: $e")
            }
            val mime = try { ctx.contentResolver.getType(u) } catch (_: Exception) { null }
            name = name.ifEmpty { u.lastPathSegment.orEmpty() }.substringAfterLast('/').ifEmpty { "file" }
            Item(u, name, size, mime ?: inc.mime?.takeIf { '*' !in it } ?: "application/octet-stream")
        }
        return { // on the main thread, where the rest of this is used
            for (it in got) {
                val id = UUID.randomUUID().toString()
                items[id] = it
                order += id
            }
            if (inc.text.isNotEmpty()) text = inc.text
        }
    }

    /** The page's message with everything still waiting; null = nothing is. */
    fun message(server: String): JSONObject? {
        if (order.isEmpty() && text.isEmpty()) return null
        val list = JSONArray()
        for (id in order) items[id]?.let {
            list.put(JSONObject().put("id", id).put("name", it.name).put("size", it.size).put("mime", it.mime))
        }
        return JSONObject().put("t", "share").put("items", list).put("text", text).put("server", server)
    }

    /** The page has these (attached, or the person said no): forget them. */
    fun done(ids: JSONArray?) {
        for (i in 0 until (ids?.length() ?: 0)) {
            val id = ids!!.optString(i)
            items.remove(id)
            order.remove(id)
        }
        text = ""
    }

    /** shouldInterceptRequest's part: null = not one of ours. */
    fun intercept(origin: String?, req: WebResourceRequest): WebResourceResponse? {
        val u = req.url
        val path = u.path ?: return null
        if (!path.startsWith(PATH) || origin == null || Server.origin(u) != origin) return null
        val item = items[path.removePrefix(PATH)]
        try {
            val stream = item?.let { ctx.contentResolver.openInputStream(it.uri) }
            if (stream != null) {
                return WebResourceResponse(item.mime, null, 200, "OK", mapOf("Cache-Control" to "no-store"), stream)
            }
        } catch (e: Exception) { // gone, or the other app took the permission back
            Log.w("Share", "can't read a shared file: $e")
        }
        return WebResourceResponse("text/plain", "utf-8", 410, "Gone", mapOf("Cache-Control" to "no-store"), ByteArrayInputStream(ByteArray(0)))
    }

    companion object {
        private const val PATH = "/_shared/"

        /**
         * What an intent from another app shares, null = it isn't a share. Only content uris from other apps: a file://
         * path, or a uri of our own provider, would have us read our own private files on some app's word.
         */
        fun from(ctx: Context, intent: Intent): Incoming? {
            val uris = when (intent.action) {
                Intent.ACTION_SEND -> listOfNotNull(IntentCompat.getParcelableExtra(intent, Intent.EXTRA_STREAM, Uri::class.java))
                Intent.ACTION_SEND_MULTIPLE ->
                    IntentCompat.getParcelableArrayListExtra(intent, Intent.EXTRA_STREAM, Uri::class.java).orEmpty().filterNotNull()
                Intent.ACTION_VIEW -> listOfNotNull(intent.data)
                else -> return null
            }.filter { it.scheme == ContentResolver.SCHEME_CONTENT && it.authority?.substringAfterLast('@') != "${ctx.packageName}.files" }
            // A link or a passage shared as text. With files along it is usually their caption, worth keeping too
            val text = if (intent.action == Intent.ACTION_VIEW) "" else intent.getCharSequenceExtra(Intent.EXTRA_TEXT)?.toString().orEmpty().trim()
            return Incoming(uris, text, intent.type)
        }
    }
}
