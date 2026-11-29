package io.github.zbysir.gerdr

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import java.lang.ref.WeakReference

/**
 * "Gerdr call in progress": a foreground service held while a page runs a live voice call (an add-on's WebRTC call,
 * bridge `call`, MainActivity.setCall). Without it a locked phone cut the caller off: the shell paused the WebView in
 * the background (MainActivity.onPause), and Android lets an app in the background record only from a foreground
 * service of type microphone. The service does no work itself; the call stays in the page. It exists for its type
 * (microphone + mediaPlayback), its notification (back to the App, and a hang-up button the page acts on) and a
 * partial wake lock so the CPU keeps the page's network and timers going with the screen off.
 *
 * Android 14+ only starts a microphone-type service while the App is in front: the page begins the call while the
 * person is looking at it (they just dialled), so starting it then works. A start refused anyway (the call connected
 * after they left) is swallowed: the call then lasts as long as the App stays in front, as before.
 */
class CallService : Service() {
    private var wake: PowerManager.WakeLock? = null

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_HANGUP -> {
                owner?.get()?.hangUpCall() ?: stopSelf()
                return START_NOT_STICKY
            }
        }
        channel(this)
        val title = intent?.getStringExtra(EXTRA_TITLE)?.ifEmpty { null } ?: getString(R.string.call_title)
        val hangUp = PendingIntent.getService(
            this, 1, Intent(this, CallService::class.java).setAction(ACTION_HANGUP), PendingIntent.FLAG_IMMUTABLE,
        )
        val note = NotificationCompat.Builder(this, CH_CALL)
            .setSmallIcon(R.drawable.ic_notify)
            .setContentTitle(title)
            .setContentText(getString(R.string.call_text))
            .setOngoing(true)
            .setCategory(NotificationCompat.CATEGORY_CALL)
            .setUsesChronometer(true)
            .setWhen(System.currentTimeMillis())
            .setContentIntent(NoticeService.openApp(this, null))
            .addAction(0, getString(R.string.call_hangup), hangUp)
            .build()
        var type = 0
        if (Build.VERSION.SDK_INT >= 29) type = type or ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK
        if (Build.VERSION.SDK_INT >= 30) type = type or ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE
        try {
            ServiceCompat.startForeground(this, ID_CALL, note, type)
        } catch (_: Exception) {
            // Not in front any more (Android 14's microphone rule) or no RECORD_AUDIO: no background call this time
            stopSelf()
            return START_NOT_STICKY
        }
        if (wake == null) {
            // Capped so a page that never says the call ended can't hold the CPU up forever
            wake = getSystemService(PowerManager::class.java)
                .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "gerdr:call")
                .apply { acquire(4 * 60 * 60 * 1000L) }
        }
        // Killed by the system = the process (and the page's call) went with it: nothing to come back for
        return START_NOT_STICKY
    }

    override fun onDestroy() {
        wake?.let { if (it.isHeld) it.release() }
        wake = null
        super.onDestroy()
    }

    companion object {
        private const val CH_CALL = "call"
        private const val ID_CALL = 3
        private const val ACTION_HANGUP = "io.github.zbysir.gerdr.CALL_HANGUP"
        private const val EXTRA_TITLE = "title"

        /** The window whose page holds the call: the hang-up button goes to it. One call at a time across windows */
        private var owner: WeakReference<MainActivity>? = null

        fun start(act: MainActivity, title: String) {
            owner = WeakReference(act)
            try {
                ContextCompat.startForegroundService(act, Intent(act, CallService::class.java).putExtra(EXTRA_TITLE, title))
            } catch (_: Exception) {
                // Started from the background (Android 12+): the call goes on while the App is in front
            }
        }

        fun stop(act: MainActivity) {
            if (owner?.get() !== act) return
            owner = null
            act.stopService(Intent(act, CallService::class.java))
        }

        private fun channel(ctx: Context) {
            // LOW: always in the shade and on the lock screen, but no sound over the call itself
            ctx.getSystemService(NotificationManager::class.java).createNotificationChannel(
                NotificationChannel(CH_CALL, ctx.getString(R.string.call_channel), NotificationManager.IMPORTANCE_LOW).apply {
                    setShowBadge(false)
                },
            )
        }
    }
}
