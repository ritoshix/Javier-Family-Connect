const CACHE_NAME = 'javier-connect-v2';
const ASSETS = [
  './',
  './index.html',
  './manifest.json',
  './icons/icon-192.png',
  './icons/icon-512.png'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(ASSETS))
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    )
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;
  const url = new URL(event.request.url);
  if (url.pathname.startsWith('/api/')) return;
  event.respondWith(
    caches.match(event.request).then((cached) => {
      return cached || fetch(event.request).then((response) => {
        if (response && response.status === 200 && response.type === 'basic') {
          const clone = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(event.request, clone));
        }
        return response;
      }).catch(() => caches.match('./index.html'));
    })
  );
});

// BACKGROUND WEB PUSH LISTENER (Wakes device even when app tab is closed)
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
  const options = {
    body: payload.body,
    icon: './icons/icon-192.png',
    badge: './icons/icon-192.png',
    tag: isCall ? 'javier-incoming-call' : `javier-msg-${payload.channel}`,
    renotify: true,
    requireInteraction: isCall,
    vibrate: isCall ? [300, 150, 300, 150, 400] : [150, 80, 150],
    data: {
      url: `./index.html?channel=${encodeURIComponent(payload.channel || 'family')}${isCall ? `&incomingCall=${encodeURIComponent(payload.callId || '1')}&video=${payload.videoMode ? '1' : '0'}` : ''}`
    },
    actions: isCall
      ? [
          { action: 'answer', title: 'Answer Call' },
          { action: 'dismiss', title: 'Dismiss' }
        ]
      : [{ action: 'open', title: 'Open Chat' }]
  };

  event.waitUntil(self.registration.showNotification(payload.title, options));
});

// NOTIFICATION TAP HANDLER (Focus existing window or launch standalone PWA)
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

// BACKGROUND SYNC FOR QUEUED OFFLINE MESSAGES
self.addEventListener('sync', (event) => {
  if (event.tag === 'javier-outbox-sync') {
    event.waitUntil(
      self.clients.matchAll({ includeUncontrolled: true }).then((clients) => {
        clients.forEach((client) => client.postMessage({ type: 'FLUSH_OUTBOX' }));
      })
    );
  }
});
