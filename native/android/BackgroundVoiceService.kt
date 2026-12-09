package app.javierconnect.calls

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.os.IBinder

/** Android 8+ service. Start from the visible call screen after granting RECORD_AUDIO. */
class BackgroundVoiceService : Service() {
    /** The Application owns the call engine across activity recreation. */
    interface CallHost {
        // Called on the main thread. Start or stop media promptly; do network work off the main thread.
        fun startVoice(session: CallSignaling.Session, join: Boolean, onEnded: () -> Unit)
        fun stopVoice(session: CallSignaling.Session)
    }

    private var active: CallSignaling.Session? = null
    private val host: CallHost? get() = application as? CallHost

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_LEAVE) {
            stopSelf()
            return START_NOT_STICKY
        }
        if (active != null) return START_NOT_STICKY
        val callId = intent?.getStringExtra(EXTRA_CALL)
        val sessionId = intent?.getStringExtra(EXTRA_SESSION)
        val callHost = host
        if (intent?.action != ACTION_START || callId == null || sessionId == null || callHost == null ||
            checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED
        ) {
            stopSelf()
            return START_NOT_STICKY
        }

        val session = CallSignaling.Session(callId, sessionId)
        val notification = callNotification()
        if (android.os.Build.VERSION.SDK_INT >= 30) {
            startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE)
        } else {
            startForeground(NOTIFICATION_ID, notification)
        }
        active = session
        try {
            callHost.startVoice(session, intent.getBooleanExtra(EXTRA_JOIN, false)) {
                mainExecutorCompat { if (active == session) stopSelf() }
            }
        } catch (error: Exception) {
            stopSelf()
            android.util.Log.e("BackgroundVoiceService", "Could not start voice media", error)
        }
        return START_NOT_STICKY
    }

    override fun onDestroy() {
        val session = active
        active = null
        try {
            if (session != null) host?.stopVoice(session)
        } finally {
            stopForeground(STOP_FOREGROUND_REMOVE)
            super.onDestroy()
        }
    }

    private fun mainExecutorCompat(action: () -> Unit) {
        android.os.Handler(mainLooper).post { action() }
    }

    private fun callNotification(): Notification {
        getSystemService(NotificationManager::class.java).createNotificationChannel(
            NotificationChannel(CHANNEL, "Family Room calls", NotificationManager.IMPORTANCE_LOW)
        )
        val flags = PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        val leave = PendingIntent.getService(this, 0, Intent(this, javaClass).setAction(ACTION_LEAVE), flags)
        val builder = Notification.Builder(this, CHANNEL)
            .setSmallIcon(android.R.drawable.stat_sys_phone_call)
            .setContentTitle("Family Room voice call")
            .setCategory(Notification.CATEGORY_CALL)
            .setOngoing(true)
            .addAction(Notification.Action.Builder(null, "Leave call", leave).build())
        packageManager.getLaunchIntentForPackage(packageName)?.let {
            builder.setContentIntent(PendingIntent.getActivity(this, 0, it, flags))
        }
        return builder.build()
    }

    companion object {
        private const val CHANNEL = "jfc-voice"
        private const val NOTIFICATION_ID = 1042
        private const val ACTION_START = "app.javierconnect.calls.START"
        private const val ACTION_LEAVE = "app.javierconnect.calls.LEAVE"
        private const val EXTRA_CALL = "call"
        private const val EXTRA_SESSION = "session"
        private const val EXTRA_JOIN = "join"

        fun start(context: Context, session: CallSignaling.Session, join: Boolean) {
            val intent = Intent(context, BackgroundVoiceService::class.java).setAction(ACTION_START)
                .putExtra(EXTRA_CALL, session.callId)
                .putExtra(EXTRA_SESSION, session.sessionId)
                .putExtra(EXTRA_JOIN, join)
            context.startForegroundService(intent)
        }
    }
}
