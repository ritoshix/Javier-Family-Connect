const { getAuth } = require('firebase-admin/auth');
const { getFirestore } = require('firebase-admin/firestore');
const { adminApp, activeAccount, describeConfigError } = require('../server/firebase');
const { getVapidDetails, notifyDevice } = require('../server/web-push');

const ringMs = 45_000;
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
  if (!body || !['startCall', 'endCall'].includes(body.action) ||
      typeof body.callId !== 'string' || !/^call_[0-9a-f-]{36}$/.test(body.callId) ||
      (body.action === 'startCall' && typeof body.videoMode !== 'boolean')) {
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
    const signal = db.doc('callSignals/family');
    const result = await db.runTransaction(async transaction => {
      const [account, current] = await transaction.getAll(users.doc(identity.uid), signal);
      const profile = account.data();
      if (!activeAccount(profile)) return { status: 403 };
      const previous = current.data();

      if (body.action === 'endCall') {
        if (previous?.callId !== body.callId || previous.from?.id !== identity.uid) {
          return { status: 403 };
        }
        transaction.delete(signal);
        return { status: 204 };
      }

      const now = Date.now();
      if (previous?.expiresAt > now) {
        const sameCall = previous.callId === body.callId && previous.from?.id === identity.uid;
        return { status: sameCall ? 204 : 409 };
      }
      const call = {
        callId: body.callId,
        channel: 'family',
        from: {
          id: identity.uid,
          name: typeof profile.displayName === 'string' ? profile.displayName.slice(0, 100) : 'Family member',
          emoji: Object.hasOwn(roles, profile.familyRole) ? roles[profile.familyRole] : '👤'
        },
        videoMode: body.videoMode,
        expiresAt: now + ringMs
      };
      transaction.set(signal, call);
      return { status: 204, call };
    });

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
