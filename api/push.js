const { createHmac } = require('node:crypto');
const { getAuth } = require('firebase-admin/auth');
const { getFirestore } = require('firebase-admin/firestore');
const { adminApp, activeAccount, describeConfigError } = require('../server/firebase');
const { getVapidDetails, notifyDevice } = require('../server/web-push');

const ringMs = 45_000;
const callLeaseMs = 90_000;
const maxCallMs = 2 * 60 * 60 * 1000;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function validDescription(sdp) {
  return typeof sdp === 'string' && sdp.length <= 24_000 && /^v=0\r?\n/.test(sdp);
}

function iceServersFor(uid) {
  const servers = [{ urls: 'stun:stun.l.google.com:19302' }];
  const urls = (process.env.TURN_URLS || '').split(',').map(url => url.trim())
    .filter(url => /^turns?:[^\s]+$/.test(url));
  const secret = process.env.TURN_SHARED_SECRET;
  if (urls.length && secret) {
    const username = `${Math.floor(Date.now() / 1000) + maxCallMs / 1000 + 300}:${uid}`;
    const credential = createHmac('sha1', secret).update(username).digest('base64');
    servers.push({ urls, username, credential });
  }
  return servers;
}
const roles = { parent: '🛡️', son: '🚀', daughter: '🌸', relative: '👤' };

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const vapidDetails = getVapidDetails();
  if (req.method === 'GET' && req.query?.action === 'vapid') {
    return res.status(200).json({ publicKey: vapidDetails.publicKey || '' });
  }
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'GET, POST');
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
  const { action, callId, videoMode, sdp, sessionId } = body || {};
  if (!['iceConfig', 'startCall', 'joinCall', 'answerCall', 'renewCall', 'endCall'].includes(action) ||
      (action !== 'iceConfig' && (typeof callId !== 'string' ||
        !callId.startsWith('call_') || !uuid.test(callId.slice(5)))) ||
      (action === 'startCall' && (typeof videoMode !== 'boolean' || !validDescription(sdp))) ||
      (action === 'answerCall' && !validDescription(sdp)) ||
      (['joinCall', 'answerCall'].includes(action) && (typeof sessionId !== 'string' || !uuid.test(sessionId)))) {
    return res.status(400).end();
  }
  let app;
  try {
    app = adminApp();
  } catch (error) {
    console.error('Call alert configuration:', describeConfigError(error));
    return res.status(503).end();
  }
  let identity;
  try {
    identity = await getAuth(app).verifyIdToken(bearer[1]);
  } catch {
    return res.status(401).end();
  }
  if (identity.email_verified !== true) return res.status(403).end();

  try {
    const db = getFirestore(app);
    const users = db.collection('users');
    const accountRef = users.doc(identity.uid);
    if (action === 'iceConfig') {
      if (!activeAccount((await accountRef.get()).data())) return res.status(403).end();
      return res.status(200).json({ iceServers: iceServersFor(identity.uid) });
    }

    const signal = db.doc('callSignals/family');
    const mediaRef = db.doc('callMedia/family');
    const result = await db.runTransaction(async transaction => {
      const [account, current, description] = await transaction.getAll(accountRef, signal, mediaRef);
      const profile = account.data();
      if (!activeAccount(profile)) return { status: 403 };
      const previous = current.data();
      const media = description.data();
      const now = Date.now();
      const isCurrent = previous?.callId === callId && media?.callId === callId;

      if (action === 'endCall') {
        if (!isCurrent || ![media.callerId, media.calleeId].includes(identity.uid)) return { status: 403 };
        transaction.delete(signal);
        transaction.delete(mediaRef);
        return { status: 204 };
      }

      if (action === 'joinCall') {
        if (!isCurrent || previous.expiresAt <= now) return { status: 410 };
        if (media.callerId === identity.uid) return { status: 403 };
        if (media.calleeId) {
          const sameDevice = media.calleeId === identity.uid && media.calleeSessionId === sessionId;
          return sameDevice ? { status: 200, body: { offer: media.offer } } : { status: 409 };
        }
        const expiresAt = now + callLeaseMs;
        transaction.update(mediaRef, { calleeId: identity.uid, calleeSessionId: sessionId,
          hardExpiryAt: now + maxCallMs, validUntil: new Date(expiresAt) });
        transaction.update(signal, { answered: true, expiresAt });
        return { status: 200, body: { offer: media.offer } };
      }

      if (action === 'renewCall') {
        if (!isCurrent || previous.expiresAt <= now || !media.answer) return { status: 410 };
        if (![media.callerId, media.calleeId].includes(identity.uid)) return { status: 403 };
        const expiresAt = Math.min(now + callLeaseMs, media.hardExpiryAt);
        // Both peers can renew. Skip the second write if the first peer already renewed.
        if (expiresAt > previous.expiresAt + 10_000) {
          transaction.update(signal, { expiresAt });
          transaction.update(mediaRef, { validUntil: new Date(expiresAt) });
        }
        return { status: 204 };
      }

      if (action === 'answerCall') {
        if (!isCurrent || previous.expiresAt <= now) return { status: 410 };
        if (media.calleeId !== identity.uid || media.calleeSessionId !== sessionId) return { status: 403 };
        if (media.answer) return { status: media.answer === sdp ? 204 : 409 };
        transaction.update(mediaRef, { answer: sdp });
        return { status: 204 };
      }

      if (previous?.expiresAt > now) {
        const sameCall = isCurrent && media.callerId === identity.uid;
        return { status: sameCall ? 204 : 409 };
      }
      const call = {
        callId,
        channel: 'family',
        from: {
          id: identity.uid,
          name: typeof profile.displayName === 'string' ? profile.displayName.slice(0, 100) : 'Family member',
          emoji: Object.hasOwn(roles, profile.familyRole) ? roles[profile.familyRole] : '👤'
        },
        videoMode,
        answered: false,
        expiresAt: now + ringMs
      };
      transaction.set(signal, call);
      transaction.set(mediaRef, {
        callId, callerId: identity.uid, offer: sdp, validUntil: new Date(call.expiresAt)
      });
      return { status: 204, call };
    });

    if (result.body) return res.status(result.status).json(result.body);
    if (!result.call || !vapidDetails.publicKey || !vapidDetails.privateKey) {
      return res.status(result.status).end();
    }

    try {
      const members = await users.where('status', '==', 'active').get();
      const recipients = members.docs.filter(member => member.id !== identity.uid && activeAccount(member.data()));
      const groups = await Promise.all(recipients.map(member => member.ref.collection('chatPushDevices').get()));
      const payload = JSON.stringify({
        type: 'call',
        title: result.call.videoMode ? 'Incoming Video Call' : 'Incoming Voice Call',
        body: `${result.call.from.name} is calling the Family Room.`,
        channel: 'family',
        callId: result.call.callId,
        videoMode: result.call.videoMode
      });
      await Promise.all(groups.flatMap(group => group.docs).map(device => notifyDevice(device, payload, vapidDetails, 45)));
    } catch (error) {
      // The Firestore call signal remains available if push delivery fails.
      console.warn('Call push dispatch failed', error.code || 'unknown');
    }
    return res.status(result.status).end();
  } catch (error) {
    console.error('Call signal failed', error.code || 'unknown');
    return res.status(503).end();
  }
};
