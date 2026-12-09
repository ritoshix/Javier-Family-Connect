import Foundation

struct CallSignaling {
    struct Session {
        let callId: String
        let sessionId: String
    }

    struct Participant: Hashable {
        let uid: String
        let sessionId: String
    }

    struct IceServer: Decodable {
        let urls: [String]
        let username: String?
        let credential: String?

        private enum CodingKeys: String, CodingKey { case urls, username, credential }

        init(from decoder: Decoder) throws {
            let values = try decoder.container(keyedBy: CodingKeys.self)
            if let list = try? values.decode([String].self, forKey: .urls) {
                urls = list
            } else {
                urls = [try values.decode(String.self, forKey: .urls)]
            }
            username = try values.decodeIfPresent(String.self, forKey: .username)
            credential = try values.decodeIfPresent(String.self, forKey: .credential)
        }
    }

    enum SignalingError: Error {
        case invalidResponse
        case status(Int)
    }

    let idToken: () async throws -> String
    private let api = URL(string: "https://javier-connect.vercel.app/api/")!

    func newSession() -> Session {
        Session(callId: "group_" + UUID().uuidString.lowercased(), sessionId: UUID().uuidString.lowercased())
    }

    func start(_ session: Session, video: Bool = false) async throws {
        try await membership("startCall", session, fields: ["videoMode": video])
    }

    func join(_ session: Session) async throws { try await membership("joinCall", session) }
    func renew(_ session: Session) async throws { try await membership("renewCall", session) }
    func leave(_ session: Session) async throws { try await membership("leaveCall", session) }

    func signal(_ session: Session, localUid: String, peer: Participant, sdp: String) async throws {
        try await membership("signalPeer", session, fields: [
            "peerUid": peer.uid,
            "peerSessionId": peer.sessionId,
            "descriptionType": localUid < peer.uid ? "offer" : "answer",
            "sdp": sdp
        ])
    }

    func iceServers() async throws -> [IceServer] {
        struct Response: Decodable { let iceServers: [IceServer] }
        let data = try await post("push", body: ["action": "iceConfig"], expectedStatus: 200)
        return try JSONDecoder().decode(Response.self, from: data).iceServers
    }

    func peerDocumentId(callId: String, local: Participant, remote: Participant) -> String {
        let (first, second) = local.uid < remote.uid ? (local, remote) : (remote, local)
        return [callId, first.uid, second.uid, first.sessionId, second.sessionId].joined(separator: "~")
    }

    private func membership(_ action: String, _ session: Session, fields: [String: Any] = [:]) async throws {
        var body = fields
        body["action"] = action
        body["callId"] = session.callId
        body["sessionId"] = session.sessionId
        _ = try await post("group-call", body: body, expectedStatus: 204)
    }

    private func post(_ endpoint: String, body: [String: Any], expectedStatus: Int) async throws -> Data {
        var request = URLRequest(url: api.appendingPathComponent(endpoint), timeoutInterval: 15)
        request.httpMethod = "POST"
        let token = try await idToken()
        request.setValue("Bearer " + token, forHTTPHeaderField: "Authorization")
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONSerialization.data(withJSONObject: body)
        let (data, response) = try await URLSession.shared.data(for: request)
        guard let http = response as? HTTPURLResponse else { throw SignalingError.invalidResponse }
        guard http.statusCode == expectedStatus else { throw SignalingError.status(http.statusCode) }
        return data
    }
}
