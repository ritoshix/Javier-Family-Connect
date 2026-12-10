import FirebaseFirestore
import Foundation
import WebRTC

/// One negotiation per peer session. The caller owns the peer and closes it when this fails.
@MainActor
final class VoiceNegotiation {
    private enum NegotiationError: Error { case missingDescription, noCandidates }

    private let peer: RTCPeerConnection
    private let signaling: CallSignaling
    private let session: CallSignaling.Session
    private let local: CallSignaling.Participant
    private let remote: CallSignaling.Participant
    private let document: DocumentReference
    private let onFailure: (Error) -> Void
    private var listener: ListenerRegistration?
    private var outgoing: Task<Void, Never>?
    private var incoming: Task<Void, Never>?
    private var started = false
    private var stopped = false

    init(db: Firestore, peer: RTCPeerConnection, signaling: CallSignaling, session: CallSignaling.Session,
         local: CallSignaling.Participant, remote: CallSignaling.Participant, onFailure: @escaping (Error) -> Void) {
        self.peer = peer
        self.signaling = signaling
        self.session = session
        self.local = local
        self.remote = remote
        self.onFailure = onFailure
        document = db.collection("groupCallPeers").document(
            signaling.peerDocumentId(callId: session.callId, local: local, remote: remote)
        )
    }

    func start() {
        guard !started, !stopped else { return }
        started = true
        let offerer = local.uid < remote.uid
        let expected = offerer ? "answer" : "offer"
        listener = document.addSnapshotListener(includeMetadataChanges: true) { [weak self] snapshot, error in
            Task { @MainActor in
                guard let self, !self.stopped, self.incoming == nil else { return }
                if let error { self.fail(error); return }
                guard let snapshot, !snapshot.metadata.isFromCache,
                      let description = snapshot.get(expected) as? String else { return }
                self.incoming = Task {
                    do {
                        try await self.setDescription(RTCSessionDescription(type: offerer ? .answer : .offer,
                                                                            sdp: description), local: false)
                        if !offerer { try await self.publish(offer: false) }
                    } catch { self.fail(error) }
                }
            }
        }
        if offerer {
            outgoing = Task {
                do { try await publish(offer: true) }
                catch { fail(error) }
            }
        }
    }

    func stop() {
        stopped = true
        listener?.remove()
        listener = nil
        outgoing?.cancel()
        incoming?.cancel()
        outgoing = nil
        incoming = nil
    }

    private func fail(_ error: Error) {
        guard !stopped else { return }
        stop()
        onFailure(error)
    }

    private func publish(offer: Bool) async throws {
        try Task.checkCancellation()
        let constraints = RTCMediaConstraints(mandatoryConstraints: nil, optionalConstraints: nil)
        let description: RTCSessionDescription = try await withCheckedThrowingContinuation { continuation in
            let complete: (RTCSessionDescription?, Error?) -> Void = { description, error in
                if let error { continuation.resume(throwing: error) }
                else if let description { continuation.resume(returning: description) }
                else { continuation.resume(throwing: NegotiationError.missingDescription) }
            }
            if offer { peer.offer(for: constraints, completionHandler: complete) }
            else { peer.answer(for: constraints, completionHandler: complete) }
        }
        try await setDescription(description, local: true)
        for _ in 0..<80 {
            if peer.iceGatheringState == .complete { break }
            try await Task.sleep(nanoseconds: 100_000_000)
        }
        try Task.checkCancellation()
        guard let sdp = peer.localDescription?.sdp, sdp.contains("a=candidate:") else {
            throw NegotiationError.noCandidates
        }
        try await signaling.signal(session, localUid: local.uid, peer: remote, sdp: sdp)
    }

    private func setDescription(_ description: RTCSessionDescription, local: Bool) async throws {
        try Task.checkCancellation()
        try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
            let complete: (Error?) -> Void = { error in
                if let error { continuation.resume(throwing: error) }
                else { continuation.resume() }
            }
            if local { peer.setLocalDescription(description, completionHandler: complete) }
            else { peer.setRemoteDescription(description, completionHandler: complete) }
        }
    }
}
