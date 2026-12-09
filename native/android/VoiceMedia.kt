package app.javierconnect.calls

import org.webrtc.AudioSource
import org.webrtc.AudioTrack
import org.webrtc.MediaConstraints
import org.webrtc.PeerConnection
import org.webrtc.PeerConnectionFactory

/**
 * Audio for one Family Room session. The call host supplies an initialized
 * factory and calls these methods on a single engine thread.
 */
class VoiceMedia(
    private val factory: PeerConnectionFactory,
    iceServers: List<CallSignaling.IceServer>
) : AutoCloseable {
    private val servers = iceServers.map { server ->
        val builder = PeerConnection.IceServer.builder(server.urls)
        server.username?.let { builder.setUsername(it) }
        server.credential?.let { builder.setPassword(it) }
        builder.createIceServer()
    }
    private val source: AudioSource = factory.createAudioSource(MediaConstraints())
    private val microphone: AudioTrack = factory.createAudioTrack("family-mic", source)
    private val peers = mutableMapOf<CallSignaling.Participant, PeerConnection>()
    private var closed = false

    /** The participant session is part of the key so a rejoin uses a fresh peer. */
    fun addPeer(participant: CallSignaling.Participant, observer: PeerConnection.Observer): PeerConnection {
        check(!closed) { "Voice session has ended" }
        peers[participant]?.let { return it }
        val configuration = PeerConnection.RTCConfiguration(servers).apply {
            sdpSemantics = PeerConnection.SdpSemantics.UNIFIED_PLAN
        }
        val peer = checkNotNull(factory.createPeerConnection(configuration, observer))
        try {
            checkNotNull(peer.addTrack(microphone, listOf("family-voice")))
            peers[participant] = peer
            return peer
        } catch (error: Exception) {
            peer.dispose()
            throw error
        }
    }

    fun setMuted(muted: Boolean) {
        if (!closed) microphone.setEnabled(!muted)
    }

    fun removePeer(participant: CallSignaling.Participant) {
        peers.remove(participant)?.dispose()
    }

    override fun close() {
        if (closed) return
        closed = true
        microphone.setEnabled(false)
        peers.values.forEach { it.dispose() }
        peers.clear()
        microphone.dispose()
        source.dispose()
    }
}
