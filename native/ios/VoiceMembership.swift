import FirebaseFirestore
import Foundation

/// One coordinator per call. Keep it alive with the CallKit controller.
@MainActor
final class VoiceMembership {
    private let db: Firestore
    private let signaling: CallSignaling
    private let uid: String
    private let session: CallSignaling.Session
    private let updatePeers: (Set<CallSignaling.Participant>) -> Void
    private let onEnded: (Error?) -> Void
    private var listener: ListenerRegistration?
    private var heartbeat: Task<Void, Never>?
    private var started = false
    private var ended = false

    init(db: Firestore, signaling: CallSignaling, uid: String, session: CallSignaling.Session,
         updatePeers: @escaping (Set<CallSignaling.Participant>) -> Void, onEnded: @escaping (Error?) -> Void) {
        self.db = db
        self.signaling = signaling
        self.uid = uid
        self.session = session
        self.updatePeers = updatePeers
        self.onEnded = onEnded
    }

    func start(join: Bool) async {
        guard !started, !ended else { return }
        started = true
        do {
            if join { try await signaling.join(session) }
            else { try await signaling.start(session) }
            if ended {
                try? await signaling.leave(session)
                return
            }
            observeRoom()
            heartbeat = Task { [weak self] in
                while !Task.isCancelled {
                    do { try await Task.sleep(nanoseconds: 30_000_000_000) }
                    catch { return }
                    guard let self, !self.ended else { return }
                    await self.renew()
                }
            }
        } catch {
            if ended { try? await signaling.leave(session) }
            else { stop(error: error) }
        }
    }

    func stop(error: Error? = nil) {
        guard !ended else { return }
        ended = true
        heartbeat?.cancel()
        heartbeat = nil
        listener?.remove()
        listener = nil
        onEnded(error)
        if started {
            let client = signaling
            let activeSession = session
            Task { try? await client.leave(activeSession) }
        }
    }

    private func observeRoom() {
        listener = db.document("groupCallSignals/family")
            .addSnapshotListener(includeMetadataChanges: true) { [weak self] snapshot, error in
                Task { @MainActor in
                    guard let self, !self.ended else { return }
                    if let error { self.stop(error: error); return }
                    guard let snapshot, !snapshot.metadata.isFromCache else { return }
                    let now = Date()
                    let members = (snapshot.get("members") as? [String: [String: Any]] ?? [:])
                        .compactMap { uid, fields -> CallSignaling.Participant? in
                            guard let id = fields["sessionId"] as? String,
                                  let expiry = fields["validUntil"] as? Timestamp,
                                  expiry.dateValue() > now else { return nil }
                            return CallSignaling.Participant(uid: uid, sessionId: id)
                        }
                    let local = CallSignaling.Participant(uid: self.uid, sessionId: self.session.sessionId)
                    if snapshot.get("callId") as? String == self.session.callId, members.contains(local) {
                        self.updatePeers(Set(members.filter { $0.uid != self.uid }))
                    } else {
                        self.stop()
                    }
                }
            }
    }

    private func renew() async {
        do {
            try await signaling.renew(session)
        } catch CallSignaling.SignalingError.status(let status) where [401, 403, 410].contains(status) {
            stop(error: CallSignaling.SignalingError.status(status))
        } catch {
            // The next heartbeat retries a temporary network failure.
        }
    }
}
