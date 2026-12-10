import AVFoundation
import CallKit
import Foundation

/// Keep one instance on the app's call controller for the lifetime of the process.
final class BackgroundVoiceCall: NSObject, CXProviderDelegate {
    private let provider: CXProvider
    private let controller = CXCallController()
    private let startMedia: () -> Void
    private let stopMedia: () -> Void
    private let audioActive: (AVAudioSession, Bool) -> Void
    private var callID: UUID?

    init(startMedia: @escaping () -> Void, stopMedia: @escaping () -> Void,
         audioActive: @escaping (AVAudioSession, Bool) -> Void) {
        let configuration = CXProviderConfiguration()
        configuration.supportsVideo = false
        configuration.maximumCallGroups = 1
        configuration.maximumCallsPerCallGroup = 1
        configuration.supportedHandleTypes = [.generic]
        provider = CXProvider(configuration: configuration)
        self.startMedia = startMedia
        self.stopMedia = stopMedia
        self.audioActive = audioActive
        super.init()
        provider.setDelegate(self, queue: .main)
    }

    /// Call on the main queue after a user starts or joins the room.
    func start(completion: @escaping (Error?) -> Void) {
        guard callID == nil else {
            completion(NSError(domain: "JavierFamilyConnect", code: 1,
                               userInfo: [NSLocalizedDescriptionKey: "A voice call is already active."]))
            return
        }
        let id = UUID()
        callID = id
        let action = CXStartCallAction(call: id, handle: CXHandle(type: .generic, value: "Family Room"))
        controller.request(CXTransaction(action: action)) { error in
            DispatchQueue.main.async {
                if error != nil, self.callID == id { self.callID = nil }
                completion(error)
            }
        }
    }

    func end(completion: @escaping (Error?) -> Void) {
        guard let id = callID else { completion(nil); return }
        controller.request(CXTransaction(action: CXEndCallAction(call: id)), completion: completion)
    }

    func connected() {
        guard let id = callID else { return }
        provider.reportOutgoingCall(with: id, connectedAt: Date())
    }

    func ended(reason: CXCallEndedReason) {
        guard let id = callID else { return }
        provider.reportCall(with: id, endedAt: Date(), reason: reason)
        cleanup()
    }

    func provider(_ provider: CXProvider, perform action: CXStartCallAction) {
        guard callID == action.callUUID else { action.fail(); return }
        do {
            try AVAudioSession.sharedInstance().setCategory(.playAndRecord, mode: .voiceChat)
            provider.reportOutgoingCall(with: action.callUUID, startedConnectingAt: Date())
            action.fulfill()
            startMedia()
        } catch {
            cleanup()
            action.fail()
        }
    }

    func provider(_ provider: CXProvider, perform action: CXEndCallAction) {
        guard callID == action.callUUID else { action.fail(); return }
        cleanup()
        action.fulfill()
    }

    func provider(_ provider: CXProvider, didActivate audioSession: AVAudioSession) {
        if callID != nil { audioActive(audioSession, true) }
    }

    func provider(_ provider: CXProvider, didDeactivate audioSession: AVAudioSession) {
        audioActive(audioSession, false)
    }

    func providerDidReset(_ provider: CXProvider) { cleanup() }

    private func cleanup() {
        guard callID != nil else { return }
        callID = nil
        stopMedia()
    }
}
