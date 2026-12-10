import AVFoundation
import FirebaseFirestore
import Foundation
import WebRTC

/// The iOS app's call host retains one of these until its end callback runs.
@MainActor
final class VoiceSession {
    private let db: Firestore
    private let signaling: CallSignaling
    private let session: CallSignaling.Session
    private let local: CallSignaling.Participant
    private let factory: RTCPeerConnectionFactory
    private let delegateFor: (CallSignaling.Participant) -> RTCPeerConnectionDelegate
    private let onEnded: (Error?) -> Void
    private let onPeerError: (CallSignaling.Participant, Error) -> Void
    private var peers: [CallSignaling.Participant: VoiceNegotiation] = [:]
    private var delegates: [CallSignaling.Participant: RTCPeerConnectionDelegate] = [:]
    private var failedPeers: Set<CallSignaling.Participant> = []
    private var media: VoiceMedia?
    private var audioSession: AVAudioSession?
    private var latestParticipants: Set<CallSignaling.Participant> = []
    private var preparing = false
    private var muted = false
    private var stopped = false
    private lazy var membership = VoiceMembership(
        db: db, signaling: signaling, uid: local.uid, session: session,
        updatePeers: { [weak self] participants in self?.updatePeers(participants) },
        onEnded: { [weak self] error in self?.ended(error) }
    )

    init(db: Firestore, signaling: CallSignaling, uid: String, session: CallSignaling.Session,
         factory: RTCPeerConnectionFactory,
         delegateFor: @escaping (CallSignaling.Participant) -> RTCPeerConnectionDelegate,
         onEnded: @escaping (Error?) -> Void,
         onPeerError: @escaping (CallSignaling.Participant, Error) -> Void) {
        self.db = db
        self.signaling = signaling
        self.session = session
        self.local = CallSignaling.Participant(uid: uid, sessionId: session.sessionId)
        self.factory = factory
        self.delegateFor = delegateFor
        self.onEnded = onEnded
        self.onPeerError = onPeerError
    }

    func start(join: Bool) async { await membership.start(join: join) }
    func stop() { membership.stop() }

    func setMuted(_ value: Bool) {
        muted = value
        media?.setMuted(value)
    }

    func audioSessionChanged(_ session: AVAudioSession, active: Bool) {
        guard !stopped else { return }
        audioSession = active ? session : nil
        media?.audioSessionChanged(session, active: active)
    }

    private func updatePeers(_ participants: Set<CallSignaling.Participant>) {
        latestParticipants = participants
        failedPeers.formIntersection(participants)
        for departed in Set(peers.keys).subtracting(participants) {
            peers.removeValue(forKey: departed)?.stop()
            media?.removePeer(departed)
            delegates.removeValue(forKey: departed)
        }
        let newcomers = participants.subtracting(peers.keys).subtracting(failedPeers)
        guard !newcomers.isEmpty else { return }
        guard let media else {
            prepareMedia()
            return
        }
        for participant in newcomers {
            do {
                let delegate = delegateFor(participant)
                let peer = try media.addPeer(participant, delegate: delegate)
                delegates[participant] = delegate
                let negotiation = VoiceNegotiation(db: db, peer: peer, signaling: signaling,
                                                   session: session, local: local, remote: participant) { [weak self] error in
                    self?.failPeer(participant, error)
                }
                peers[participant] = negotiation
                negotiation.start()
            } catch {
                failPeer(participant, error)
            }
        }
    }

    private func prepareMedia() {
        guard !preparing else { return }
        preparing = true
        Task { [weak self] in
            guard let self else { return }
            defer { self.preparing = false }
            do {
                let servers = try await self.signaling.iceServers()
                guard !self.stopped else { return }
                let media = VoiceMedia(factory: self.factory, iceServers: servers)
                media.setMuted(self.muted)
                if let audioSession = self.audioSession { media.audioSessionChanged(audioSession, active: true) }
                self.media = media
                self.updatePeers(self.latestParticipants)
            } catch {
                if !self.stopped { self.membership.stop(error: error) }
            }
        }
    }

    private func failPeer(_ participant: CallSignaling.Participant, _ error: Error) {
        peers.removeValue(forKey: participant)?.stop()
        media?.removePeer(participant)
        delegates.removeValue(forKey: participant)
        failedPeers.insert(participant)
        onPeerError(participant, error)
    }

    private func ended(_ error: Error?) {
        stopped = true
        peers.values.forEach { $0.stop() }
        peers.removeAll()
        media?.close()
        media = nil
        delegates.removeAll()
        audioSession = nil
        onEnded(error)
    }
}
