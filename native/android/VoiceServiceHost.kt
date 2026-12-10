package app.javierconnect.calls

import android.os.Handler
import android.os.Looper
import com.google.firebase.firestore.FirebaseFirestore
import org.webrtc.PeerConnection
import org.webrtc.PeerConnectionFactory

/** Delegate the Application's BackgroundVoiceService.CallHost methods to this instance. */
class VoiceServiceHost(
    private val db: FirebaseFirestore,
    private val factory: PeerConnectionFactory,
    private val currentAccount: () -> Account?,
    private val observerFor: (CallSignaling.Participant) -> PeerConnection.Observer,
    private val onError: (Exception) -> Unit
) : BackgroundVoiceService.CallHost {
    data class Account(val uid: String, val signaling: CallSignaling)
    private data class Active(val key: CallSignaling.Session, val voice: VoiceSession)

    private val main = Handler(Looper.getMainLooper())
    private var active: Active? = null

    override fun startVoice(session: CallSignaling.Session, join: Boolean, onEnded: () -> Unit) {
        if (active != null) {
            try {
                onError(IllegalStateException("The previous voice call is still closing"))
            } finally {
                onEnded()
            }
            return
        }
        val account = currentAccount()
        if (account == null) {
            try {
                onError(IllegalStateException("Sign in before joining a Family Room call"))
            } finally {
                onEnded()
            }
            return
        }

        val voice = VoiceSession(db, account.signaling, account.uid, session, factory, observerFor,
            onEnded = { error ->
                main.post {
                    if (active?.key == session) {
                        active = null
                        try {
                            if (error != null) onError(error)
                        } finally {
                            onEnded()
                        }
                    }
                }
            },
            onPeerError = { _, error ->
                main.post { if (active?.key == session) onError(error) }
            })
        active = Active(session, voice)
        voice.start(join)
    }

    override fun stopVoice(session: CallSignaling.Session) {
        active?.takeIf { it.key == session }?.voice?.stop()
    }

    fun setMuted(muted: Boolean) { active?.voice?.setMuted(muted) }

    /** Call before clearing Firebase authentication so Leave can still be authorized. */
    fun stopActiveCall() { active?.voice?.stop() }
}
