const { getAuth } = require('firebase-admin/auth');
const { FieldValue, getFirestore } = require('firebase-admin/firestore');
const { adminApp, activeAccount, describeConfigError } = require('../server/firebase');
const { getVapidDetails, notifyDevice } = require('../server/web-push');
const { iceServersFor } = require('../server/call-config');

const maxMembers = 10;
const leaseMs = 90_000;
const ringMs = 45_000;
const maxCallMs = 2 * 60 * 60 * 1000;
const uidPattern = /^[A-Za-z0-9_-]{1,128}$/;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const roles = { parent: '🛡️', son: '🚀', daughter: '🌸', relative: '👤' };

function isSessionId(value) {
  return typeof value === 'string' && uuid.test(value);
}

function pairId(callId, firstUid, secondUid, firstMember, secondMember) {
  return firstUid < secondUid
    ? [callId, firstUid, secondUid, firstMember.sessionId, secondMember.sessionId].join('~')
    : [callId, secondUid, firstUid, secondMember.sessionId, firstMember.sessionId].join('~');
}

function logMembership(db, transaction, uid, member, verb) {
  const timestamp = Date.now();
  transaction.set(db.collection('rooms').doc('family').collection('messages').doc(), {
    senderId: uid, senderName: member.name, senderRole: member.role, senderEmoji: member.emoji,
    text: `${member.name} ${verb} the call.`, createdAt: FieldValue.serverTimestamp(),
    ts: timestamp, isCallLog: true
  });
}

function removeMember(db, transaction, call, members, uid) {
  const member = members[uid];
  for (const [peerUid, peer] of Object.entries(members)) {
    if (peerUid === uid) continue;
    transaction.delete(db.collection('groupCallPeers').doc(pairId(call.callId, uid, peerUid, member, peer)));
  }
  delete members[uid];
  logMembership(db, transaction, uid, member, 'left');
}

async function updateGroup(db, uid, body, profileRef) {
  const { action, callId, sessionId, videoMode, peerUid, peerSessionId, descriptionType, sdp } = body;
  const group = db.doc('groupCallSignals/family');
  return db.runTransaction(async transaction => {
    const [profileSnapshot, groupSnapshot] = await transaction.getAll(profileRef, group);
    const profile = profileSnapshot.data();
    if (!activeAccount(profile)) return { status: 403 };
    const existing = groupSnapshot.data();
    const now = Date.now();
    const members = { __proto__: null, ...existing?.members };
    const usable = existing?.expiresAt > now && existing.hardExpiresAt > now &&
      Object.values(members).some(entry => entry.validUntil.toMillis() > now);
    const member = members[uid];
    const validMember = member?.sessionId === sessionId && member.validUntil.toMillis() > now;

    if (action === 'signalPeer') {
      const peer = members[peerUid];
      if (!usable || existing.callId !== callId || !validMember ||
          peer?.sessionId !== peerSessionId || peer.validUntil.toMillis() <= now) return { status: 403 };
      const offering = uid < peerUid;
      if (descriptionType !== (offering ? 'offer' : 'answer')) return { status: 403 };

      const ref = db.collection('groupCallPeers').doc(pairId(callId, uid, peerUid, member, peer));
      const saved = (await transaction.get(ref)).data();
      if (!offering && !saved?.offer) return { status: 409 };
      if (saved?.[descriptionType]) {
        return { status: saved[descriptionType] === sdp ? 204 : 409 };
      }
      transaction.set(ref, { [descriptionType]: sdp }, { merge: true });
      return { status: 204 };
    }

    if (action === 'startCall' && usable) {
      const sameStart = existing.callId === callId && validMember;
      return { status: sameStart ? 204 : 409 };
    }
    const history = action === 'startCall' ? db.collection('groupCallHistory').doc(callId) : null;
    if (history && (await transaction.get(history)).exists) return { status: 409 };
    if (action !== 'startCall' && (!usable || existing.callId !== callId)) return { status: 410 };
    if (['leaveCall', 'renewCall'].includes(action) && !validMember) return { status: 403 };

    for (const [key, previous] of Object.entries(members)) {
      if (!usable || previous.validUntil.toMillis() <= now) removeMember(db, transaction, existing, members, key);
    }

    const role = Object.hasOwn(roles, profile.familyRole) ? profile.familyRole : 'relative';
    const name = typeof profile.displayName === 'string' && profile.displayName.trim()
      ? profile.displayName.trim().slice(0, 100) : 'Family member';
    const current = action === 'startCall'
      ? { callId, videoMode, from: { id: uid, name }, ringUntil: now + ringMs, hardExpiresAt: now + maxCallMs }
      : existing;

    if (action === 'joinCall' || action === 'startCall') {
      if (members[uid]) {
        if (members[uid].sessionId === sessionId) return { status: 204 };
        removeMember(db, transaction, current, members, uid);
      }
      if (Object.keys(members).length >= maxMembers) return { status: 409 };
      members[uid] = {
        sessionId, name, role, emoji: roles[role],
        validUntil: new Date(Math.min(now + leaseMs, current.hardExpiresAt))
      };
      logMembership(db, transaction, uid, members[uid], 'joined');
    } else if (action === 'leaveCall') {
      removeMember(db, transaction, current, members, uid);
    } else {
      members[uid] = { ...members[uid], validUntil: new Date(Math.min(now + leaseMs, current.hardExpiresAt)) };
    }

    const live = Object.values(members);
    const expiresAt = live.length
      ? Math.max(...live.map(entry => entry.validUntil instanceof Date ? entry.validUntil.getTime() : entry.validUntil.toMillis()))
      : now;
    transaction.set(group, { ...current, members, expiresAt });
    if (history) {
      transaction.create(history, {
        startedAt: FieldValue.serverTimestamp(), callerName: name, videoMode
      });
    }
    return { status: 204, started: action === 'startCall' ? current : null };
  });
}

async function sendCallAlerts(db, call, vapid) {
  if (!vapid.publicKey || !vapid.privateKey) {
    console.warn('Call push skipped: missing VAPID configuration');
    return;
  }
  const users = await db.collection('users').where('status', '==', 'active').get();
  const devices = await Promise.all(users.docs
    .filter(member => member.id !== call.from.id && activeAccount(member.data()))
    .map(member => member.ref.collection('chatPushDevices').get()));
  const payload = JSON.stringify({
    type: 'call', title: call.videoMode ? 'Group video call' : 'Group voice call',
    body: `${call.from.name} started a call in the Family Room.`,
    channel: 'family', callId: call.callId, videoMode: call.videoMode
  });
  const registered = devices.flatMap(snapshot => snapshot.docs);
  if (!registered.length) {
    console.info('Call push skipped: no registered recipient devices');
    return;
  }
  const ttl = Math.floor((call.ringUntil - Date.now()) / 1000);
  if (ttl <= 0) return;
  const results = await Promise.all(registered.map(device => notifyDevice(device, payload, vapid, ttl, 'high')));
  console.info('Call push dispatch', { registered: registered.length, accepted: results.filter(Boolean).length });
}

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') return res.status(405).end();
  const bearer = /^Bearer (\S+)$/.exec(req.headers.authorization || '');
  if (!bearer) return res.status(401).end();
  let body;
  try {
    body = typeof req.body === 'string' ? JSON.parse(req.body) : req.body;
  } catch {
    return res.status(400).end();
  }
  if (!body) return res.status(400).end();
  const { action, callId, sessionId, peerUid, peerSessionId, descriptionType, sdp } = body;
  if (!['startCall', 'joinCall', 'leaveCall', 'renewCall', 'signalPeer'].includes(action) ||
      typeof callId !== 'string' || !callId.startsWith('group_') || !isSessionId(callId.slice(6)) ||
      !isSessionId(sessionId) || (action === 'startCall' && typeof body.videoMode !== 'boolean') ||
      (action === 'signalPeer' && (typeof peerUid !== 'string' || !uidPattern.test(peerUid) ||
        !isSessionId(peerSessionId) || !['offer', 'answer'].includes(descriptionType) ||
        typeof sdp !== 'string' || sdp.length > 24_000 || !/^v=0\r?\n/.test(sdp)))) {
    return res.status(400).end();
  }

  let app;
  try {
    app = adminApp();
  } catch (error) {
    console.error('Group call configuration:', describeConfigError(error));
    return res.status(503).end();
  }
  let identity;
  try {
    identity = await getAuth(app).verifyIdToken(bearer[1]);
  } catch {
    return res.status(401).end();
  }
  if (identity.email_verified !== true || !uidPattern.test(identity.uid) || identity.uid === peerUid) {
    return res.status(403).end();
  }

  try {
    const db = getFirestore(app);
    const result = await updateGroup(db, identity.uid, body, db.collection('users').doc(identity.uid));
    if (result.started) {
      await sendCallAlerts(db, result.started, getVapidDetails())
        .catch(error => console.warn('Group call push failed:', error.code || 'unknown'));
    }
    return res.status(result.status).end();
  } catch (error) {
    console.error('Group call request failed:', error.code || 'unknown');
    return res.status(503).end();
  }
};
