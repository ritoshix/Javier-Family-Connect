package app.javierconnect.calls

import com.google.firebase.firestore.FirebaseFirestore
import com.google.firebase.firestore.ListenerRegistration
import com.google.firebase.firestore.MetadataChanges
import java.util.concurrent.ScheduledExecutorService
import java.util.concurrent.TimeUnit
import org.webrtc.MediaConstraints
import org.webrtc.PeerConnection
import org.webrtc.SdpObserver
import org.webrtc.SessionDescription

/** One negotiation per peer session. Call start and stop on the call engine's serial worker. */
class VoiceNegotiation(
    private val db: FirebaseFirestore,
    private val worker: ScheduledExecutorService,
    private val peer: PeerConnection,
    private val signaling: CallSignaling,
    private val session: CallSignaling.Session,
    private val local: CallSignaling.Participant,
    private val remote: CallSignaling.Participant,
    private val onFailure: (Exception) -> Unit
) {
    private var listener: ListenerRegistration? = null
    private var stopped = false
    private var applying = false
    private val offerer = local.uid < remote.uid

    fun start() {
        if (stopped || listener != null) return
        val key = signaling.peerDocumentId(session.callId, local, remote)
        listener = db.collection("groupCallPeers").document(key)
            .addSnapshotListener(worker, MetadataChanges.INCLUDE) { snapshot, error ->
                if (stopped || applying) return@addSnapshotListener
                if (error != null) {
                    fail(error)
                    return@addSnapshotListener
                }
                val expected = if (offerer) "answer" else "offer"
                val sdp = snapshot?.takeUnless { it.metadata.isFromCache }?.getString(expected)
                    ?: return@addSnapshotListener
                applying = true
                val type = if (offerer) SessionDescription.Type.ANSWER else SessionDescription.Type.OFFER
                peer.setRemoteDescription(observer(onSet = { if (!offerer) createDescription() }),
                    SessionDescription(type, sdp))
            }
        if (offerer) createDescription()
    }

    fun stop() {
        stopped = true
        listener?.remove()
        listener = null
    }

    private fun createDescription() {
        val callback = observer(onCreate = { description ->
            peer.setLocalDescription(observer(onSet = {
                publishWhenGathered(System.nanoTime() + TimeUnit.SECONDS.toNanos(8))
            }), description)
        })
        val constraints = MediaConstraints()
        if (offerer) peer.createOffer(callback, constraints) else peer.createAnswer(callback, constraints)
    }

    private fun publishWhenGathered(deadline: Long) {
        if (stopped) return
        if (peer.iceGatheringState() != PeerConnection.IceGatheringState.COMPLETE && System.nanoTime() < deadline) {
            worker.schedule({ publishWhenGathered(deadline) }, 100, TimeUnit.MILLISECONDS)
            return
        }
        val sdp = peer.localDescription?.description
        if (sdp == null || !sdp.contains("a=candidate:")) {
            fail(IllegalStateException("No media network route"))
            return
        }
        try {
            signaling.signal(session, local.uid, remote, sdp)
        } catch (error: Exception) {
            fail(error)
        }
    }

    private fun observer(
        onCreate: (SessionDescription) -> Unit = {},
        onSet: () -> Unit = {}
    ) = object : SdpObserver {
        override fun onCreateSuccess(description: SessionDescription) = dispatch { onCreate(description) }
        override fun onSetSuccess() = dispatch(onSet)
        override fun onCreateFailure(message: String) = dispatch { fail(IllegalStateException(message)) }
        override fun onSetFailure(message: String) = dispatch { fail(IllegalStateException(message)) }
    }

    private fun dispatch(action: () -> Unit) {
        try {
            worker.execute { if (!stopped) action() }
        } catch (_: java.util.concurrent.RejectedExecutionException) {
            // The call engine has already stopped.
        }
    }

    private fun fail(error: Exception) {
        if (stopped) return
        stop()
        onFailure(error)
    }
}
