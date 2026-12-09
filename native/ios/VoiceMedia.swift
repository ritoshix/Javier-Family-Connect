import AVFoundation
import WebRTC

/// Audio for one Family Room session. Use on the same serial queue as the call controller.
final class VoiceMedia {
    enum MediaError: Error {
        case sessionEnded
        case peerCreationFailed
        case microphoneAttachmentFailed
    }

    private let factory: RTCPeerConnectionFactory
    private let servers: [RTCIceServer]
    private let source: RTCAudioSource
    private let microphone: RTCAudioTrack
    private let audio = RTCAudioSession.sharedInstance()
    private var peers: [CallSignaling.Participant: RTCPeerConnection] = [:]
    private var activeAudioSession: AVAudioSession?
    private var closed = false

    init(factory: RTCPeerConnectionFactory, iceServers: [CallSignaling.IceServer]) {
        self.factory = factory
        servers = iceServers.map { server in
            RTCIceServer(urlStrings: server.urls, username: server.username ?? "", credential: server.credential ?? "")
        }
        let source = factory.audioSource(with: RTCMediaConstraints(mandatoryConstraints: nil, optionalConstraints: nil))
        self.source = source
        microphone = factory.audioTrack(with: source, trackId: "family-mic")
        audio.useManualAudio = true
        audio.isAudioEnabled = false
    }

    func addPeer(_ participant: CallSignaling.Participant, delegate: RTCPeerConnectionDelegate) throws -> RTCPeerConnection {
        guard !closed else { throw MediaError.sessionEnded }
        if let peer = peers[participant] { return peer }
        let configuration = RTCConfiguration()
        configuration.iceServers = servers
        configuration.sdpSemantics = .unifiedPlan
        let constraints = RTCMediaConstraints(mandatoryConstraints: nil, optionalConstraints: nil)
        guard let peer = factory.peerConnection(with: configuration, constraints: constraints, delegate: delegate) else {
            throw MediaError.peerCreationFailed
        }
        guard peer.add(microphone, streamIds: ["family-voice"]) != nil else {
            peer.close()
            throw MediaError.microphoneAttachmentFailed
        }
        peers[participant] = peer
        return peer
    }

    func audioSessionChanged(_ session: AVAudioSession, active: Bool) {
        if active {
            guard !closed, activeAudioSession == nil else { return }
            activeAudioSession = session
            audio.audioSessionDidActivate(session)
            audio.isAudioEnabled = true
        } else if let activated = activeAudioSession {
            activeAudioSession = nil
            audio.isAudioEnabled = false
            audio.audioSessionDidDeactivate(activated)
        }
    }

    func setMuted(_ muted: Bool) {
        if !closed { microphone.isEnabled = !muted }
    }

    func removePeer(_ participant: CallSignaling.Participant) {
        peers.removeValue(forKey: participant)?.close()
    }

    func close() {
        guard !closed else { return }
        closed = true
        microphone.isEnabled = false
        if let session = activeAudioSession { audioSessionChanged(session, active: false) }
        peers.values.forEach { $0.close() }
        peers.removeAll()
    }
}
