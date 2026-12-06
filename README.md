# Javier Family Connect (PWA + Who's Online Presence + Background Push)

A private family messaging, voice, and video calling Progressive Web App (`Javier Connect`) with permanent one-time device identity locking, live **Who's Online** presence indicators, offline Background Sync, Screen Wake Lock during calls, and real-time Web Push background alerts.

## Included Files
- `index.html` — Main PWA interface with live **Family Online** bar, channel online indicators, one-time device lock, chat, voice/video calling, offline outbox queue, and Web Push client
- `sw.js` — Service Worker handling offline caching, `push` background notifications, `notificationclick` deep-linking, and `sync` outbox flushing
- `api/push.js` — Serverless presence heartbeat, push, and sync endpoint for **Vercel** (`/api/push`)
- `package.json` — Includes `web-push` dependency and `npm run generate-vapid` helper
- `manifest.json` — Standalone PWA manifest (`Javier Family Connect` / `Javier Connect`)
- `icons/icon-192.png` & `icons/icon-512.png` — High-resolution PNG app icons

## Deploying to Vercel
1. Upload the contents of `javier-connect-pwa-v3/` to GitHub and import into **Vercel** (or run `vercel --prod`).
2. Generate VAPID keys once:
   ```bash
   npx web-push generate-vapid-keys --json
   ```
3. Add `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, and `VAPID_SUBJECT` (`mailto:you@example.com`) in **Vercel Project Settings → Environment Variables** (plus optional `UPSTASH_REDIS_REST_URL` & `UPSTASH_REDIS_REST_TOKEN` for persistent storage across cold starts) and redeploy.
