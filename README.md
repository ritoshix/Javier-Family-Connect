# Javier Family Connect (PWA + Background Web Push)

A private family messaging, voice, and video calling Progressive Web App (`Javier Connect`) with permanent one-time device identity locking, offline Background Sync, Screen Wake Lock during calls, and real-time Web Push background alerts.

## Included Files
- `index.html` — Main PWA interface, one-time device lock, chat, voice/video calling, offline outbox queue, and Web Push subscription client
- `sw.js` — Service Worker handling offline caching, `push` background notifications, `notificationclick` deep-linking, and `sync` outbox flushing
- `api/push.js` — Serverless push & sync endpoint for **Vercel** (`/api/push`) with optional Upstash/Vercel KV persistence
- `package.json` — Includes `web-push` dependency and `npm run generate-vapid` helper
- `manifest.json` — Standalone PWA manifest (`Javier Family Connect` / `Javier Connect`)
- `icons/icon-192.png` & `icons/icon-512.png` — High-resolution PNG app icons

---

## Deploying to Vercel (Recommended — Ready Out of the Box)
1. Push the contents of `javier-connect-pwa-v2/` to a GitHub repository and import it into **Vercel** (or run `vercel --prod` from the folder).
2. Generate your VAPID keys once on your computer:
   ```bash
   npx web-push generate-vapid-keys --json
   ```
3. In **Vercel Project Settings → Environment Variables**, add:
   - `VAPID_PUBLIC_KEY` = *(your generated publicKey)*
   - `VAPID_PRIVATE_KEY` = *(your generated privateKey)*
   - `VAPID_SUBJECT` = `mailto:your-email@example.com`
   - *(Optional for permanent cloud message/subscription history across cold starts)*: `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN` (free tier on Upstash / Vercel Marketplace).
4. Redeploy once after adding the environment variables.

## Deploying to Cloudflare Pages
- Upload `index.html`, `manifest.json`, `sw.js`, and `icons/` to **Cloudflare Pages**.
- Note: Cloudflare Workers/Pages Functions run on the V8 edge runtime (not Node `crypto`), so if you host the `/api/push` endpoint on Cloudflare Pages Functions (`functions/api/push.js`), use a Web Crypto Web Push helper (such as `@block65/webcrypto-web-push`) with Cloudflare KV for storing subscriptions.

## Installing on Family Devices
1. **Android (Chrome):** Open your deployed HTTPS link → tap **Install** → tap **🔔 Alerts** and allow notifications.
2. **iPhone / iPad (Safari 16.4+):** Open the link in Safari → tap **Share → Add to Home Screen** → launch **Javier Connect** from the Home Screen icon → tap **🔔 Alerts** to activate iOS background notifications.
