# Javier Family Connect

A private family communication Progressive Web App (PWA), with Firebase Authentication, Firestore chat, family account administration, presence, and a call interface.

## Main files

- `index.html` contains the app interface, Firebase authentication, Admin Dashboard, and real-time chat.
- `firebase-config.js` contains the Firebase web app configuration and designated admin email.
- `firestore.rules` contains the access controls for accounts, messages, presence, and calls.
- `presence.js` manages the Firestore roster, device heartbeats, and online status.
- `sw.js` provides the PWA cache and handles push notifications.
- `api/push.js` is the legacy Vercel endpoint for push subscriptions, call events, and legacy messages.

## Firebase setup and Phase 3 rollout

1. In the Firebase Console, select **Javier Family Connect** (`javier-family-connect`). Confirm **Authentication → Sign-in method → Email/Password** is enabled and that Firestore uses the existing **(default)** database in `asia-southeast1`.
2. Open **Firestore Database → Rules**. Paste the complete `firestore.rules` from this revision and click **Publish**. This update uses Firestore's built-in indexes and requires no new Vercel environment variables.
3. Deploy this revision to Vercel. The repository deploys from `main`. Refresh open app windows and reopen installed PWAs to load cache version `javier-connect-v11`. Coordinate the two releases closely because account approvals and profile changes from an older app version can fail after the new rules are published.
4. While online, sign in with the verified designated administrator account (`christianmjavier@gmail.com`). The app fills in directory entries for existing active accounts, including members who have never opened the new version. If a device still shows **Presence setup pending**, reconnect and sign out and back in as the admin to retry the directory setup.
5. Verify the Admin Dashboard, Family Room, and presence across the installed phones using the checklist below.

## Admin Dashboard

The designated active administrator sees **Admin** in the app header. They can review account counts, approve, suspend or reactivate family accounts, and assign Parent, Son, or Daughter. Existing Other Relative accounts retain their role until an administrator changes it. The designated administrator's account is protected against role and status changes. Use the dashboard for these changes so the account and its presence directory entry update together.

## Firestore messaging

- The Family Room and role-pair chats use Firestore documents under `rooms/{roomId}/messages`. Messages update in real time on signed-in devices.
- A role chat is shared by approved members whose role matches either side of the pair. For example, two approved Son accounts can both see the Parent–Son chat.
- New messages are saved in Firestore. The app queues selected retryable failures locally and retries when connectivity returns. Older messages that exist only in legacy browser or API storage need a separate migration.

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

Firestore has no native disconnect hook, so closing or backgrounding the app can leave an account online until its heartbeat expires. Presence traffic includes one listener per listed member, and each visible device writes a heartbeat every 30 seconds. The service worker prefers fresh app files online and keeps a cached local shell for network failures. Firebase and Tailwind are loaded from external CDNs, so a cold offline launch still depends on the browser's cache for those assets.

Private UID-based chats, authenticated server-side push, and remote WebRTC audio/video are future phases.


## Background chat alerts

The `notifyNewChatMessage` Firebase Function listens for newly saved Firestore messages, including messages saved after a device reconnects. It alerts approved recipients in the Family Room or in the two roles for a direct-message room. It skips the sender and call-log entries. A notification contains a generic message with no chat text on the lock screen. When tapped, it opens the corresponding accessible chat. Existing call alerts continue through Vercel.

### Enable delivery in production

1. Make sure `javier-family-connect` is on the **Blaze** plan and use a Firebase CLI account with permission to deploy Cloud Functions, update Firestore rules, and configure Secret Manager. The function runs in `asia-southeast1`.
2. In a secure local file outside this repository, prepare one JSON object with the existing Vercel Web Push values mapped as `subject` from `VAPID_SUBJECT`, `publicKey` from `VAPID_PUBLIC_KEY`, and `privateKey` from `VAPID_PRIVATE_KEY`. If Vercel uses the default subject, use `mailto:family@javierconnect.app`. Use the same key pair so existing browser subscriptions continue working.
3. Set the Firebase secret from that private file, then deploy the trigger and updated rules from the repository root.

   ```sh
   firebase functions:secrets:set JFC_WEB_PUSH_VAPID --project javier-family-connect --data-file /path/to/private-vapid.json
   firebase deploy --project javier-family-connect --only firestore:rules,functions:notifyNewChatMessage
   ```

4. Deploy the web app with Vercel and reopen the installed app once on every device that should receive alerts. Use **Alerts** to grant permission if needed. A device that already granted permission registers for chat alerts automatically on reopen.
5. Open a chat on one approved device, close the app on another, and send a new message. Verify that the second device receives and opens the alert, the sender receives no alert, and accounts outside a role-pair room receive no alert for that chat. On iOS use the version installed from Safari to the Home Screen.

Never commit the private key or the temporary JSON file. Delivery depends on browser and OS notification permissions, network availability, and the push provider. Keep the existing Vercel keys configured for call alerts.
