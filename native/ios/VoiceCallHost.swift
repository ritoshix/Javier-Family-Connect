import AVFoundation
import CallKit
import FirebaseFirestore
import Foundation
import WebRTC

/// Retain at app level so switching screens keeps the same call and audio session.
@MainActor
final class VoiceCallHost {
    private let db: Firestore
    private let factory: RTCPeerConnectionFactory
    private let delegateFor: (CallSignaling.Participant) -> RTCPeerConnectionDelegate
    private let onEnded: (Error?) -> Void
    private let onPeerError: (CallSignaling.Participant, Error) -> Void
    private var active: VoiceSession?
    private var shouldJoin = false
    private var reportedConnected = false

    private lazy var systemCall = BackgroundVoiceCall(
        startMedia: { [weak self] in
            MainActor.assumeIsolated {
                guard let self, let voice = self.active else { return }
                let join = self.shouldJoin
                Task { await voice.start(join: join) }
            }
        },
        stopMedia: { [weak self] in
            MainActor.assumeIsolated { self?.active?.stop() }
        },
        audioActive: { [weak self] audio, enabled in
            MainActor.assumeIsolated { self?.active?.audioSessionChanged(audio, active: enabled) }
        }
    )

    init(db: Firestore, factory: RTCPeerConnectionFactory,
         delegateFor: @escaping (CallSignaling.Participant) -> RTCPeerConnectionDelegate,
         onEnded: @escaping (Error?) -> Void,
         onPeerError: @escaping (CallSignaling.Participant, Error) -> Void) {
        self.db = db
        self.factory = factory
        self.delegateFor = delegateFor
        self.onEnded = onEnded
        self.onPeerError = onPeerError
    }

    func start(session: CallSignaling.Session, join: Bool, uid: String, signaling: CallSignaling) {
        guard active == nil else { return }
        shouldJoin = join
        reportedConnected = false
        active = VoiceSession(db: db, signaling: signaling, uid: uid, session: session,
                              factory: factory, delegateFor: delegateFor,
                              onEnded: { [weak self] error in self?.finish(error) },
                              onPeerError: onPeerError)
        systemCall.start { [weak self] error in
            guard let error else { return }
            Task { @MainActor in self?.finish(error) }
        }
    }

    /// Forward the first connected WebRTC peer event for the current session.
    func peerConnected() {
        guard active != nil, !reportedConnected else { return }
        reportedConnected = true
        systemCall.connected()
    }

    func setMuted(_ muted: Bool) { active?.setMuted(muted) }

    func leave() {
        systemCall.end { [weak self] error in
            if error != nil {
                Task { @MainActor in self?.active?.stop() }
            }
        }
    }

    private func finish(_ error: Error?) {
        guard active != nil else { return }
        active = nil
        systemCall.ended(reason: error == nil ? .remoteEnded : .failed)
        onEnded(error)
    }
}
