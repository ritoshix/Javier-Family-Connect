const { createHash } = require('node:crypto');
const { getAuth } = require('firebase-admin/auth');
const { getFirestore } = require('firebase-admin/firestore');
const { adminApp, activeAccount, describeConfigError } = require('../server/firebase');
const { supportedEndpoint, getVapidDetails, notifyDevice } = require('../server/web-push');

const maxAgeMs = 300_000;
const maxPreviewLength = 180;
const privateRoomPattern = /^private~([A-Za-z0-9_-]{1,128})~([A-Za-z0-9_-]{1,128})$/;
function parseSubscription(subscription) {
  const { endpoint, keys } = subscription || {};
  if (typeof endpoint !== 'string' || endpoint.length > 2048 || !supportedEndpoint(endpoint) ||
      typeof keys?.auth !== 'string' || !/^[A-Za-z0-9_-]{22}$/.test(keys.auth) ||
      typeof keys?.p256dh !== 'string' || !/^[A-Za-z0-9_-]{87}$/.test(keys.p256dh)) return null;
  return { endpoint, keys: { auth: keys.auth, p256dh: keys.p256dh } };
}

async function registerDevice(db, uid, subscription) {
  const ref = db.collection('users').doc(uid);
  const deviceId = createHash('sha256').update(subscription.endpoint).digest('hex');
  return db.runTransaction(async transaction => {
    const account = await transaction.get(ref);
    if (!activeAccount(account.data())) return false;
    transaction.set(ref.collection('chatPushDevices').doc(deviceId), subscription);
    return true;
  });
}

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).end();
  }
  const bearer = /^Bearer (\S+)$/.exec(req.headers.authorization || '');
  if (!bearer) return res.status(401).end();

  let body;
  try {
    body = typeof req.body === 'string' ? JSON.parse(req.body) : req.body;
  } catch {
    return res.status(400).end();
  }
  const { action, roomId, messageId, subscription } = body || {};
  const pair = typeof roomId === 'string' && privateRoomPattern.exec(roomId);
  const participants = pair && pair[1] !== pair[2] ? pair.slice(1) : null;
  const registering = action === 'register';
  const device = registering ? parseSubscription(subscription) : null;
  if (registering ? !device : ((roomId !== 'family' && !participants) ||
      typeof messageId !== 'string' || !/^[A-Za-z0-9]{20}$/.test(messageId))) {
    return res.status(400).end();
  }

  const vapidDetails = getVapidDetails();
  if (!process.env.FIREBASE_SERVICE_ACCOUNT_JSON?.trim()) {
    console.error('Chat alert configuration: MISSING_FIREBASE_SERVICE_ACCOUNT_JSON');
    return res.status(503).end();
  }
  if (!vapidDetails.publicKey || !vapidDetails.privateKey) {
    console.error('Chat alert configuration: MISSING_VAPID_KEYS');
    return res.status(503).end();
  }

  let app;
  try {
    app = adminApp();
  } catch (error) {
    console.error('Chat alert configuration:', describeConfigError(error));
    return res.status(503).end();
  }

  let identity;
  try {
    identity = await getAuth(app).verifyIdToken(bearer[1]);
  } catch {
    return res.status(401).end();
  }
  if (identity.email_verified !== true || (!registering && participants && !participants.includes(identity.uid))) {
    return res.status(403).end();
  }

  try {
    const db = getFirestore(app);
    if (registering) {
      const saved = await registerDevice(db, identity.uid, device);
      if (saved) console.info('Chat push device registered');
      return res.status(saved ? 204 : 403).end();
    }
    const messageRef = db.collection('rooms').doc(roomId).collection('messages').doc(messageId);
    const [profile, message] = await Promise.all([
      db.collection('users').doc(identity.uid).get(),
      messageRef.get()
    ]);
    const sender = profile.data();
    const saved = message.data();
    if (!activeAccount(sender) ||
        saved?.senderId !== identity.uid) return res.status(403).end();

    const savedAt = saved.createdAt?.toMillis?.();
    if (saved.isCallLog || !savedAt || Date.now() - savedAt > maxAgeMs) return res.status(204).end();

    const users = db.collection('users');
    const candidates = participants
      ? [await users.doc(participants.find(uid => uid !== identity.uid)).get()]
      : (await users.where('status', '==', 'active').get()).docs;
    const eligible = candidates.filter(member => member.id !== identity.uid && activeAccount(member.data()));
    const subscriptions = await Promise.all(eligible.map(member => member.ref.collection('chatPushDevices').get()));
    const devices = subscriptions.flatMap(snapshot => snapshot.docs);
    if (!devices.length) {
      console.info('Chat push skipped: no registered recipient devices', { eligibleAccounts: eligible.length });
      return res.status(204).end();
    }

    // Claim delivery once, even when multiple tabs retry the same saved message.
    try {
      await messageRef.collection('chatPushDispatch').doc('delivery').create({ claimedAt: new Date() });
    } catch (error) {
      if (error.code === 6 || error.code === 'already-exists') return res.status(204).end();
      throw error;
    }
    const text = typeof saved.text === 'string' ? saved.text.trim().replace(/\s+/g, ' ') : '';
    const characters = Array.from(text);
    const preview = characters.length > maxPreviewLength
      ? characters.slice(0, maxPreviewLength - 1).join('') + '…'
      : text;
    const name = typeof saved.senderName === 'string' ? saved.senderName.trim().replace(/\s+/g, ' ') : '';
    const senderName = Array.from(name).slice(0, 60).join('');
    const payload = JSON.stringify({
      type: 'message',
      title: senderName || 'Javier Family Connect',
      body: preview || 'You have a new family message.',
      channel: roomId,
      messageId,
      roomNotification: true
    });
    const results = await Promise.all(devices.map(device => notifyDevice(device, payload, vapidDetails)));
    console.info('Chat push dispatch', { registered: devices.length, accepted: results.filter(Boolean).length });
    return res.status(204).end();
  } catch (error) {
    console.error('Chat alert request failed', error.code || 'unknown');
    return res.status(503).end();
  }
};
