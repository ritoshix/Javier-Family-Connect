# Native Family Room calling

The Kotlin and Swift signaling clients use the existing authenticated Family Room call API. Supply the signed-in Firebase user's current ID token for each request. These files are intended for integration into native app projects.

## Call session

1. Observe `groupCallSignals/family` with the signed-in Firebase client. Start a new call with a new call ID and participant session ID. To join, retain the existing call ID and generate a new participant session ID.
2. Fetch the ICE configuration, open the microphone from a user action, and start or join the call. Keep the same session ID for retries. Renew every 30 seconds while the call remains active. A device lease expires after 90 seconds. Stop the call on session replacement, server rejection, or sign-out.
3. Use a WebRTC peer per other room member. The lexicographically lower UID sends the offer. Read the pair's SDP from `groupCallPeers/{pairDocumentId}` using Firestore. Send the offer or answer after gathering ICE candidates and discard a peer when its participant session changes.
4. Send Leave when the user ends their connection and release native media immediately. When the last member leaves, the room ends.

## Platform integration and device tests

- Android has a microphone foreground service and ongoing notification with return and leave actions. Merge the supplied manifest into an Android 8+ app, request microphone permission and Android 13+ notification permission, and implement the service’s `CallHost` on the Application to own the WebRTC session.
- iOS has a CallKit controller for calls started or joined from the app. Merge the supplied plist keys into the app target. Connect its media callbacks to the WebRTC engine and forward CallKit audio activation to the engine.
- Test Android with iPhone and each with the web client. Verify two-way audio after app switching and screen lock, return from an interruption, mute, leave, and cleanup. Add video Picture-in-Picture after voice passes these checks.

The VoiceMedia classes create WebRTC audio peers, share a microphone track across peers, and release it at call end. The app projects must supply the WebRTC SDK and factory, Use VoiceServiceHost as the Android Application’s service delegate and retain VoiceCallHost at app level on iOS. Each starts and stops a VoiceSession from the platform call lifecycle. VoiceSession ties together membership, microphone tracks, and per-peer negotiation. The host supplies the authenticated client, initialized WebRTC factory and peer callbacks, forwards mute and iOS audio activation, and retains the session while the app is backgrounded. VoiceNegotiation exchanges offers and answers through the existing per-peer Firestore document and waits for ICE candidates before sending SDP. VoiceMembership starts or joins the call, observes the room, and sends the 30-second heartbeat. Stop it at sign-out or when the user leaves, and close VoiceMedia from its end callback. Native app targets, installable builds, and phone tests are pending.
