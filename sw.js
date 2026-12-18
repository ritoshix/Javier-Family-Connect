const APP_BUILD = 52;
const APP_RELEASE = '1.4.3';
const SHELL_TIMEOUT_MS = 4_000;
const APP_NOTES = ["Incoming calls use urgent background alerts and can refresh the call screen when a push arrives."];
const CACHE_NAME = `javier-connect-v${APP_BUILD}`;
const ASSETS = [
  './',
  './index.html',
  './firebase-config.js',
  './presence.js',
  './group-call.js',
  './app-sounds.js',
  './manifest.json',
  './icons/icon-192.png',
  './icons/icon-512.png'
];

const ASSET_URLS = new Set(ASSETS.map(asset => new URL(asset, self.registration.scope).href));
const INDEX_URL = new URL('./index.html', self.registration.scope).href;

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE_NAME).then(async (cache) => {
    await cache.addAll(ASSETS.map(asset => new Request(new URL(asset, self.registration.scope), {
      cache: 'reload'
    })));
    await self.skipWaiting();
  }));
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter(key => key.startsWith('javier-connect-') && key !== CACHE_NAME)
      .map(key => caches.delete(key)));
    await self.clients.claim();
  })());
});

self.addEventListener('message', event => {
  if (event.data?.type === 'GET_APP_VERSION') {
    event.source?.postMessage({ type: 'APP_VERSION', version: APP_BUILD, release: APP_RELEASE, notes: APP_NOTES });
  }
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin || url.pathname.startsWith('/api/')) return;
  const shellUrl = new URL(url);
  shellUrl.search = '';
  const navigation = request.mode === 'navigate' &&
    (shellUrl.href === self.registration.scope || shellUrl.href === INDEX_URL);
  if (!navigation && !ASSET_URLS.has(url.href)) return;

  // Reload the shell and local modules from the network so installed clients receive updates.
  event.respondWith((async () => {
    const cache = await caches.open(CACHE_NAME);
    const cacheKey = navigation ? INDEX_URL : request;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), SHELL_TIMEOUT_MS);
    try {
      const response = await fetch(request, { cache: 'no-cache', signal: controller.signal });
      if (response.ok) {
        await cache.put(cacheKey, response.clone()).catch(() => {});
        // A stalled response body can abort while the cache is copying it.
        controller.signal.throwIfAborted();
      }
      if (response.status >= 500) return (await cache.match(cacheKey)) || response;
      return response;
    } catch {
      return await cache.match(cacheKey) || Response.error();
    } finally {
      clearTimeout(timeout);
    }
  })());
});

self.addEventListener('push', (event) => {
  let payload = {
    title: 'Javier Family Connect',
    body: 'New family message or call',
    type: 'message',
    channel: 'family',
    callId: '',
    videoMode: false
  };
  try {
    if (event.data) {
      payload = { ...payload, ...event.data.json() };
    }
  } catch (e) {
    if (event.data) payload.body = event.data.text();
  }

  const isCall = payload.type === 'call';
  const target = new URL('./index.html', self.registration.scope);
  target.searchParams.set(payload.roomNotification ? 'room' : 'channel', payload.channel || 'family');
  if (isCall) {
    target.searchParams.set('incomingCall', payload.callId || '1');
    target.searchParams.set('video', payload.videoMode ? '1' : '0');
  }
  const options = {
    body: payload.body,
    icon: './icons/icon-192.png',
    badge: './icons/icon-192.png',
    tag: isCall ? 'javier-incoming-call' : `javier-msg-${payload.channel}`,
    renotify: true,
    requireInteraction: isCall,
    vibrate: isCall ? [300, 150, 300, 150, 400] : [150, 80, 150],
    data: {
      url: target.href
    },
    actions: isCall
      ? [
          { action: 'answer', title: 'Answer Call' },
          { action: 'dismiss', title: 'Dismiss' }
        ]
      : [{ action: 'open', title: 'Open Chat' }]
  };

  event.waitUntil((async () => {
    try {
      if (isCall || payload.messageId) {
        const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
        for (const client of windows) {
          if (client.visibilityState === 'visible') {
            client.postMessage(isCall
              ? { type: 'CALL_PUSH', callId: payload.callId }
              : { type: 'CHAT_PUSH_SOUND', messageId: payload.messageId });
          }
        }
      }
    } catch {
      // A page could disappear while receiving the message. Still show the OS alert.
    }
    await self.registration.showNotification(payload.title, options);
  })());
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  if (event.action === 'dismiss') return;

  const targetUrl = (event.notification.data && event.notification.data.url) || './index.html';
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clientList) => {
      for (const client of clientList) {
        if ('focus' in client) {
          client.navigate(targetUrl).catch(() => {});
          return client.focus();
        }
      }
      if (self.clients.openWindow) {
        return self.clients.openWindow(targetUrl);
      }
    })
  );
});

self.addEventListener('sync', (event) => {
  if (event.tag === 'javier-outbox-sync') {
    event.waitUntil(
      self.clients.matchAll({ includeUncontrolled: true }).then((clients) => {
        clients.forEach((client) => client.postMessage({ type: 'FLUSH_OUTBOX' }));
      })
    );
  }
});
