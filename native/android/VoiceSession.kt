package app.javierconnect.calls

import com.google.firebase.firestore.FirebaseFirestore
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.ScheduledThreadPoolExecutor
import org.webrtc.PeerConnection
import org.webrtc.PeerConnectionFactory

/** The Android service host retains one of these until its end callback runs. */
class VoiceSession(
    private val db: FirebaseFirestore,
    private val signaling: CallSignaling,
    uid: String,
    private val session: CallSignaling.Session,
    private val factory: PeerConnectionFactory,
    private val observerFor: (CallSignaling.Participant) -> PeerConnection.Observer,
    private val onEnded: (Exception?) -> Unit,
    private val onPeerError: (CallSignaling.Participant, Exception) -> Unit
) {
    private val worker = ScheduledThreadPoolExecutor(1)
    private val local = CallSignaling.Participant(uid, session.sessionId)
    private val peers = mutableMapOf<CallSignaling.Participant, VoiceNegotiation>()
    private val failedPeers = mutableSetOf<CallSignaling.Participant>()
    private var media: VoiceMedia? = null
    private var muted = false
    private val membership = VoiceMembership(db, signaling, uid, session, ::updatePeers, ::ended, worker)

    fun start(join: Boolean) = membership.start(join)
    fun stop() = membership.stop()

    fun setMuted(value: Boolean) {
        try {
            worker.execute {
                muted = value
                media?.setMuted(value)
            }
        } catch (_: RejectedExecutionException) {
            // The session closed before the mute action reached the worker.
        }
    }

    private fun updatePeers(participants: Set<CallSignaling.Participant>) {
        failedPeers.retainAll(participants)
        for (departed in peers.keys.toSet() - participants) {
            peers.remove(departed)?.stop()
            media?.removePeer(departed)
        }
        val newcomers = participants - peers.keys - failedPeers
        if (newcomers.isEmpty()) return
        val audio = try {
            media ?: VoiceMedia(factory, signaling.iceServers()).also {
                it.setMuted(muted)
                media = it
            }
        } catch (error: Exception) {
            for (participant in newcomers) failPeer(participant, error)
            return
        }
        for (participant in newcomers) {
            try {
                val peer = audio.addPeer(participant, observerFor(participant))
                val negotiation = VoiceNegotiation(db, worker, peer, signaling, session, local, participant) { error ->
                    failPeer(participant, error)
                }
                peers[participant] = negotiation
                negotiation.start()
            } catch (error: Exception) {
                failPeer(participant, error)
            }
        }
    }

    private fun failPeer(participant: CallSignaling.Participant, error: Exception) {
        peers.remove(participant)?.stop()
        media?.removePeer(participant)
        failedPeers.add(participant)
        onPeerError(participant, error)
    }

    private fun ended(error: Exception?) {
        peers.values.forEach { it.stop() }
        peers.clear()
        media?.close()
        media = null
        onEnded(error)
    }
}
