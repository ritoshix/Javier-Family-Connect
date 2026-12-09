# Javier Family Connect

A private family communication Progressive Web App (PWA), with Firebase Authentication, Firestore chat, family account administration, presence, and a call interface.

## Main files

- `index.html` contains the app interface, Firebase authentication, Admin Dashboard, and real-time chat.
- `firebase-config.js` contains the Firebase web app configuration and designated admin email.
- `firestore.rules` contains the access controls for accounts, messages, presence, and calls.
- `presence.js` manages the Firestore roster, device heartbeats, and online status.
- `sw.js` provides the PWA cache and handles push notifications.
- `api/push.js` is the Vercel endpoint for authenticated Family Room call signals and the public push key.

## Firebase setup and Phase 3 rollout

1. In the Firebase Console, select **Javier Family Connect** (`javier-family-connect`). Confirm **Authentication → Sign-in method → Email/Password** is enabled and that Firestore uses the existing **(default)** database in `asia-southeast1`.
2. Open **Firestore Database → Rules**. Paste the complete `firestore.rules` from this revision and click **Publish**. This update uses Firestore's built-in indexes and requires no new Vercel environment variables.
3. Deploy this revision to Vercel. The repository deploys from `main`. Refresh open app windows and reopen installed PWAs to load cache version `javier-connect-v27`. Coordinate the two releases closely because account approvals and profile changes from an older app version can fail after the new rules are published.
4. While online, sign in with the verified designated administrator account (`christianmjavier@gmail.com`). The app fills in directory entries for existing active accounts, including members who have never opened the new version. If a device still shows **Presence setup pending**, reconnect and sign out and back in as the admin to retry the directory setup.
5. Verify the Admin Dashboard, Family Room, and presence across the installed phones using the checklist below.

## Admin Dashboard

The designated active administrator sees **Admin** in the app header. They can review account counts, approve, suspend or reactivate family accounts, and assign Parent, Son, or Daughter. Existing Other Relative accounts retain their role until an administrator changes it. The designated administrator's account is protected against role and status changes. Use the dashboard for these changes so the account and its presence directory entry update together.

## Firestore messaging

- Tap a name in the family presence bar to open a private chat. New private rooms are keyed by the two Firebase UIDs. Firestore requires a verified, approved participant to read them. The other participant must also be approved before a new message can be sent.
- The Family Room still supports group messages. The Parent History tab remains read-only. The Son and Daughter History tabs are hidden, and their old messages stay in Firestore under the original permissions.
- Chats open on the latest 50 messages. Use **Load earlier messages** to browse older history. Messages are written to Firestore. Selected retryable failures are queued locally. Unsent drafts addressed to legacy role rooms stay in the local outbox and are never sent to an inferred recipient.
- Family Room voice and video calls support up to ten approved accounts, including the caller. The active-call banner lets family members join, reopen the call screen, or rejoin.

### Read receipts

Private messages display **Seen** once the other participant reaches the message. Family Room senders can open **Seen by** to see the list of family members who reached it. The app records each account's latest visible message when the chat is in the foreground. Earlier messages count as seen once that position advances. Notifications do not mark messages as seen. The latest outgoing message shows **Sent** until another account records a read receipt. The archived role chats have no read receipts.

### Private-chat and read-receipt rollout

Publish the complete rules for the default Firestore database, then deploy the app and Vercel alert endpoint from the same revision. Reopen installed apps so they load cache `javier-connect-v27`. An older app can still display role history after the rules update, but attempts to send to those rooms are rejected.

## Firestore presence

- `presenceMembers/{uid}` holds an active account's display name and family role. Emails and account administration fields remain in `users/{uid}`. Approval, suspension, and family-role edits update the directory atomically with the profile.
- `presence/{uid}/devices/{deviceId}` stores `online` and a Firestore server timestamp in `lastSeen`. Each browser storage profile keeps a random device ID. The presence bar shows each UID once and considers it online if any of its devices has a heartbeat less than 90 seconds old.
- A visible, signed-in app sends a heartbeat every 30 seconds and refreshes after returning to the foreground or reconnecting. Signing out attempts to mark that browser's device offline before ending the session. If connectivity is lost, the app is closed, or the sign-out write times out, the last heartbeat expires. Last seen records the newest confirmed device activity or sign-out.
- Only verified active accounts can read presence. Only the account owner can write under their UID. Device documents stay in Firestore to retain last-seen data. Clearing browser storage creates a new device identity, and old devices age out of online status. Expiry is evaluated against the viewing device's clock.

## Testing checklist

- Sign in as the admin and confirm the directory includes existing approved members, including an offline Other Relative. Confirm pending accounts cannot access the app or presence.
- Approve a member and confirm they appear in the directory. Suspend and reactivate them while their app is open. Confirm their access and directory entry track the dashboard status.
- Sign in as two members with the same family role. Confirm they have separate presence entries and that the app marks only the signed-in account as **You**.
- Sign in on two devices using one account. Sign out of the first and verify the account stays online. Sign out of the second and verify it goes offline and shows a last-seen time.
- Disconnect or close one phone. On a connected phone, verify it goes offline 90 seconds after its last heartbeat. Reconnect or reopen it and verify it returns online.
- From the three installed phones, open the Family Room, load existing history, and send a message from each. Open a role chat and verify the correct room and history load.
- After deploying from `main`, reopen an older installed PWA and verify it loads the updated presence bar. Check the existing notification and call controls on the real devices.

## Remaining limitations

Firestore has no native disconnect hook, so closing or backgrounding the app can leave an account online until its heartbeat expires. Presence traffic includes one listener per listed member, and each visible device writes a heartbeat every 30 seconds. The service worker prefers fresh app files online and falls back to the saved local shell when startup requests fail or stall. Firebase and Tailwind are loaded from external CDNs, so a cold offline launch still depends on the browser's cache for those assets.



## Background chat alerts on Firebase Spark and Vercel

After Firestore confirms a message was saved, the sender's app asks Vercel to send a background alert. The Vercel endpoint verifies the Firebase ID token, current account status, room access, and ownership of that message. Private chat alerts go only to the other approved participant if they enabled Alerts. Chat notifications show the sender’s name and a short message preview. The phone’s notification preview settings control whether it appears on the lock screen. Family Room calls use the same verified, per-device subscriptions as chat alerts.

1. In Firebase Console, publish this revision's complete `firestore.rules` for the existing default Firestore database. The account's device registration uses these rules. This deployment requires no Cloud Functions or Firebase Blaze plan.
2. In the Google Cloud Console for the same Firebase project, create a dedicated service account for chat alerts. Grant it **Cloud Datastore User** on the project and create a JSON key for the account. In **Vercel → Project → Settings → Environment Variables**, add the entire JSON file contents as the sensitive Production variable `FIREBASE_SERVICE_ACCOUNT_JSON`. Keep the key out of source control and chat.
3. Keep the existing Vercel `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, and optional `VAPID_SUBJECT` values. Deploy this revision to Vercel after setting the variables and publishing the rules.
4. Reopen the app once on each phone and enable **Alerts** if needed. The control shows **On** after Vercel verifies the signed-in account and saves its device registration to Firestore. On iOS or iPadOS 16.4 or later, open the app from its Home Screen icon and tap **Alerts** to request the system permission. Close the receiving app, send a message from another device, and check that tapping the alert opens the chat. Verify that a private message alerts only the other participant, including when two members share a family role.

The sender's app retries its request on reopening or reconnecting for up to five minutes after saving. If the sender closes the app before it can queue the request, the saved chat message may have no alert. Vercel and Firestore usage count toward their respective free quotas.

## Unread badges

The Family Room tab and private chat buttons show unread messages from other people. Badges use the latest 25 messages per room and follow the signed-in account’s saved read position.

## Typing indicators

The Family Room and private chats show who is typing. The indicator clears when the person stops, sends, or leaves the chat. Typing signals store only a timestamp.

## Emoji reactions and queued messages

Tap a message to show or hide reactions and Seen details. Use **React** under a text message in the Family Room or a private chat. Open the reaction count to see who chose each emoji. Select the same emoji again to remove it. Each person can change only their own reaction. Reactions are visible to everyone who can read the message.

On the same device and browser profile, reopening the app with the same family account restores queued messages. The app retries when it reconnects and while it is open. Keep the app open long enough to confirm the message appears in chat. Clearing the site's data also clears its local queue.

Publish the current Firestore rules before releasing the app update that adds reactions.

## App updates

The footer shows the version currently loaded. The app shows a short notice with release highlights when it detects a newer version and remembers the version once its release notice is closed. When a newer version is ready, choose **Update now** to reload. If you close the notice first, use **Update available** next to the footer version to reopen it. A first visit sets a baseline. An existing family device without a stored version still receives an update notice. App releases start at `v1.0.0`. Increment the patch number through 9, then increment the middle number and reset the patch to 0. For example, `v1.3.9` is followed by `v1.4.0`. Historical labels stay as released. For each release, update the label, build, and release highlights in `index.html` and `sw.js` together, and add the release to the top of `releaseHistory` in `index.html`. In **Admin → Release History**, tap a version to expand or collapse its notes. The internal build increases by one so existing devices still recognize newer releases.


## Family Room voice and video calls

A Family Room call supports up to ten accounts at once. The top banner shows the active call and the current participant count. **Minimize** keeps the connection open while you read chat. **Leave call** ends only your connection. Use **Rejoin** while the call is still active. The call ends when the last person leaves. The server writes join and leave events to the Family Room and expires disconnected sessions after 90 seconds. Newer sessions replace older sessions for the same account.

**Call History** shows the latest 25 Family Room calls started since v1.2.5, with call type, initiator, and start time. Only approved family members can read the list.

The authenticated Vercel endpoint alerts other approved accounts and creates separate WebRTC connections between pairs of current participants. Only those two accounts can read each pair's signaling data. A full call can form 45 direct connections across the room. Each device can send media to nine others, so large video calls need more bandwidth and processing power. Direct connections use STUN by default. Some carriers or restrictive networks require a TURN relay. To enable it, configure the Vercel Production variables `TURN_URLS` and `TURN_SHARED_SECRET` for a coturn-compatible relay. The server generates time-limited credentials. A TURN provider may charge separately.

Messages have a short chime and incoming group calls have a separate ringtone while the app is visible and you have interacted with it. Phone settings control the sound of background Web Push notifications.

Publish the updated rules for the default Firestore database before deploying this revision. Reopen each device after deployment. Test a ten-person voice call, leave and rejoin, and verify the Family Room join/leave messages. Repeat with video and test across Wi-Fi and mobile data.
