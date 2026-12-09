# Native Family Room calling

The Kotlin and Swift signaling clients use the existing authenticated Family Room call API. Supply the signed-in Firebase user's current ID token for each request. These files are intended for integration into native app projects.

## Call session

1. Observe `groupCallSignals/family` with the signed-in Firebase client. Start a new call with a new call ID and participant session ID. To join, retain the existing call ID and generate a new participant session ID.
2. Fetch the ICE configuration, open the microphone from a user action, and start or join the call. Keep the same session ID for retries. Renew every 30 seconds while the call remains active. A device lease expires after 90 seconds. Stop the call on session replacement, server rejection, or sign-out.
3. Use a WebRTC peer per other room member. The lexicographically lower UID sends the offer. Read the pair's SDP from `groupCallPeers/{pairDocumentId}` using Firestore. Send the offer or answer after gathering ICE candidates and discard a peer when its participant session changes.
4. Send Leave when the user ends their connection and release native media immediately. When the last member leaves, the room ends.

## Platform integration and device tests

- Android needs a native WebRTC engine and a microphone foreground service started from the visible call screen. Use an ongoing call notification with a return action and a leave action.
- iOS needs a native WebRTC engine, a CallKit call, and a voice audio session activated through CallKit. Enable the audio background mode for active calls.
- Test Android with iPhone and each with the web client. Verify two-way audio after app switching and screen lock, return from an interruption, mute, leave, and cleanup. Add video Picture-in-Picture after voice passes these checks.

The signaling files contain no service credentials. Native media, app projects, and installable builds are pending.
