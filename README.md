# Javier Family Connect

A private family communication Progressive Web App (PWA), with Firebase Authentication, Firestore chat, family account administration, presence, and call interface.

## Main files
- `index.html` — App interface, Firebase authentication, Admin Dashboard, and Firestore real-time chat.
- `firebase-config.js` — Firebase web app configuration and designated admin email.
- `firestore.rules` — Firestore access controls for users, family rooms, direct-message rooms, presence, and calls.
- `sw.js` — PWA service worker, offline cache, and push notification handling.
- `api/push.js` — Legacy Vercel endpoint still used for presence and call-event polling/push.

## Firebase setup
1. Enable **Authentication → Email/Password**.
2. Create the Firestore database in the `asia-southeast1` location.
3. Copy `firestore.rules` into **Firestore Database → Rules**, then click **Publish**.
4. Sign up and verify the designated administrator email: `christianmjavier@gmail.com`.
5. Sign in again. The initial admin profile should have `role: admin` and `status: active`.

## Admin Dashboard
The designated active administrator sees the **Admin** button in the app header. The dashboard lists registered accounts and allows the administrator to:
- Review pending and active account counts.
- Approve, suspend, or reactivate family accounts.
- Assign the Parent, Son, Daughter, or Other Relative family role.

The designated administrator account is protected from role/status changes in the Firestore rules.

## Firestore messaging
- The Family Room and role-pair direct-message rooms use Firestore documents under `rooms/{roomId}/messages`.
- Messages update in real time across signed-in devices through Firestore listeners.
- Message access is checked by Firestore rules. Direct-message room access is limited to active accounts whose family role matches the room's two roles.
- New chat messages are no longer sent to the legacy `/api/push` message endpoint.
- Offline message attempts are queued locally and retried when connectivity returns.

After updating `firestore.rules`, always publish the latest version from this repository in the Firebase Console. The current rules include the Firestore messaging permissions and role-pair room access.

## Deployment and cache
The repository is connected to Vercel for deployment from `main`. The service-worker cache version is incremented when app assets change. If an installed PWA still shows an older version, close/reopen it or refresh the site after Vercel finishes deploying.

## Current migration boundary
Firestore authentication, account administration, and chat messaging are integrated. Presence heartbeat and call-event signaling still use the legacy Vercel API. The call screen is not yet a complete WebRTC voice/video implementation. The legacy push endpoint must be authenticated before it is used for private family notifications. Historical messages held only in old localStorage/API storage are not automatically imported into Firestore.
