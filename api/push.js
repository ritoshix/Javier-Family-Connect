// Vercel Serverless Function: /api/push
// Handles:
//   GET  /api/push?action=vapid  -> returns VAPID public key
//   GET  /api/push?action=sync   -> returns recent messages, activeCall, and family presence map
//   POST /api/push               -> registers push subscription, updates heartbeat presence, or broadcasts message/call

const webpush = require('web-push');

const memoryStore = global.__JAVIER_STORE__ || {
  subscriptions: {},
  messages: [],
  activeCall: null,
  presence: {} // { roleOrId: { id, role, name, emoji, lastSeen, status } }
};
global.__JAVIER_STORE__ = memoryStore;

async function kvGet(key, fallback) {
  const url = process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN;
  if (!url || !token) return fallback;
  try {
    const res = await fetch(`${url}/get/${encodeURIComponent(key)}`, {
      headers: { Authorization: `Bearer ${token}` }
    });
    const data = await res.json();
    return data.result ? JSON.parse(data.result) : fallback;
  } catch (e) {
    return fallback;
  }
}

async function kvSet(key, value) {
  const url = process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN;
  if (!url || !token) return;
  try {
    await fetch(`${url}/set/${encodeURIComponent(key)}`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(JSON.stringify(value))
    });
  } catch (e) {}
}

module.exports = async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') return res.status(200).end();

  const vapidPublic = process.env.VAPID_PUBLIC_KEY || '';
  const vapidPrivate = process.env.VAPID_PRIVATE_KEY || '';
  const vapidSubject = process.env.VAPID_SUBJECT || 'mailto:family@javierconnect.app';

  if (vapidPublic && vapidPrivate) {
    webpush.setVapidDetails(vapidSubject, vapidPublic, vapidPrivate);
  }

  if (req.method === 'GET') {
    const action = req.query.action || 'sync';
    if (action === 'vapid') {
      return res.status(200).json({ publicKey: vapidPublic });
    }
    const messages = await kvGet('javier:messages', memoryStore.messages);
    const activeCall = await kvGet('javier:activeCall', memoryStore.activeCall);
    const presence = await kvGet('javier:presence', memoryStore.presence);
    return res.status(200).json({ messages, activeCall, presence, serverTime: Date.now() });
  }

  if (req.method === 'POST') {
    const body = typeof req.body === 'string' ? JSON.parse(req.body) : (req.body || {});
    const { action } = body;

    if (action === 'heartbeat') {
      const { user, status } = body;
      if (!user || !user.id) return res.status(400).json({ error: 'Missing user' });
      const presence = await kvGet('javier:presence', memoryStore.presence);
      presence[user.role] = {
        id: user.id,
        role: user.role,
        name: user.name,
        emoji: user.emoji,
        status: status || 'online',
        lastSeen: Date.now()
      };
      memoryStore.presence = presence;
      await kvSet('javier:presence', presence);
      return res.status(200).json({ ok: true, presence });
    }

    if (action === 'subscribe') {
      const { user, subscription } = body;
      if (!user || !user.id || !subscription) {
        return res.status(400).json({ error: 'Missing user or subscription' });
      }
      const subs = await kvGet('javier:subs', memoryStore.subscriptions);
      subs[user.id] = { user, subscription, updatedAt: Date.now() };
      memoryStore.subscriptions = subs;
      await kvSet('javier:subs', subs);
      return res.status(200).json({ ok: true });
    }

    if (action === 'message') {
      const { msg } = body;
      if (!msg) return res.status(400).json({ error: 'Missing msg' });
      const messages = await kvGet('javier:messages', memoryStore.messages);
      if (!messages.some((m) => m.id === msg.id)) {
        messages.push(msg);
      }
      const trimmed = messages.slice(-200);
      memoryStore.messages = trimmed;
      await kvSet('javier:messages', trimmed);

      // Update sender's presence automatically on message send
      if (msg.senderRole && msg.senderId) {
        const presence = await kvGet('javier:presence', memoryStore.presence);
        presence[msg.senderRole] = {
          id: msg.senderId,
          role: msg.senderRole,
          name: msg.senderName,
          emoji: msg.senderEmoji,
          status: 'online',
          lastSeen: Date.now()
        };
        memoryStore.presence = presence;
        await kvSet('javier:presence', presence);
      }

      if (vapidPublic && vapidPrivate) {
        const subs = await kvGet('javier:subs', memoryStore.subscriptions);
        const pushPayload = JSON.stringify({
          title: `${msg.senderEmoji || '💬'} ${msg.senderName}`,
          body: msg.text,
          type: 'message',
          channel: msg.channel
        });
        await Promise.all(
          Object.entries(subs).map(async ([devId, entry]) => {
            if (devId === msg.senderId) return;
            try {
              await webpush.sendNotification(entry.subscription, pushPayload);
            } catch (err) {
              if (err.statusCode === 404 || err.statusCode === 410) {
                delete subs[devId];
              }
            }
          })
        );
        await kvSet('javier:subs', subs);
      }
      return res.status(200).json({ ok: true });
    }

    if (action === 'call') {
      const { callEvent } = body;
      memoryStore.activeCall = callEvent && callEvent.status === 'ringing' ? callEvent : null;
      await kvSet('javier:activeCall', memoryStore.activeCall);

      if (callEvent && callEvent.status === 'ringing' && vapidPublic && vapidPrivate) {
        const subs = await kvGet('javier:subs', memoryStore.subscriptions);
        const pushPayload = JSON.stringify({
          title: `${callEvent.videoMode ? '📹 Incoming Video Call' : '📞 Incoming Voice Call'}`,
          body: `${callEvent.from.name} is calling you on Javier Family Connect`,
          type: 'call',
          channel: callEvent.channel,
          callId: callEvent.callId,
          videoMode: callEvent.videoMode
        });
        await Promise.all(
          Object.entries(subs).map(async ([devId, entry]) => {
            if (devId === callEvent.from.id) return;
            try {
              await webpush.sendNotification(entry.subscription, pushPayload);
            } catch (err) {
              if (err.statusCode === 404 || err.statusCode === 410) {
                delete subs[devId];
              }
            }
          })
        );
        await kvSet('javier:subs', subs);
      }
      return res.status(200).json({ ok: true });
    }

    return res.status(400).json({ error: 'Unknown action' });
  }

  return res.status(405).json({ error: 'Method not allowed' });
};
