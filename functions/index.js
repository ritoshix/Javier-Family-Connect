const { initializeApp } = require('firebase-admin/app');
const { getFirestore } = require('firebase-admin/firestore');
const { defineSecret } = require('firebase-functions/params');
const { onDocumentCreated } = require('firebase-functions/v2/firestore');
const { logger } = require('firebase-functions');
const webPush = require('web-push');

initializeApp();
const db = getFirestore();
const vapid = defineSecret('JFC_WEB_PUSH_VAPID');
const familyRoles = ['daughter', 'parent', 'relative', 'son'];
const directRooms = new Map(familyRoles.flatMap((first, index) =>
  familyRoles.slice(index + 1).map(second => [`dm_${first}_${second}`, [first, second]])));
const acceptedPushHosts = new Set([
  'fcm.googleapis.com', 'updates.push.services.mozilla.com',
  'web.push.apple.com'
]);

function isSupportedEndpoint(endpoint) {
  try {
    const url = new URL(endpoint);
    return url.protocol === 'https:' && !url.username && !url.password && !url.port &&
      (acceptedPushHosts.has(url.hostname) || /^[a-z0-9-]+\.notify\.windows\.com$/.test(url.hostname));
  } catch {
    return false;
  }
}

exports.notifyNewChatMessage = onDocumentCreated({
  document: 'rooms/{roomId}/messages/{messageId}',
  region: 'asia-southeast1',
  secrets: [vapid]
}, async event => {
  const message = event.data?.data();
  const { roomId } = event.params;
  const roomRoles = directRooms.get(roomId);
  if (!message?.senderId || message.isCallLog || (roomId !== 'family' && !roomRoles)) return;
  // Skip delayed events to avoid notifying people about old messages.
  if (!message.createdAt?.toMillis || Date.now() - message.createdAt.toMillis() > 300_000) return;

  const credentials = JSON.parse(vapid.value());
  const members = await db.collection('users').where('status', '==', 'active').get();
  const eligible = members.docs.filter(member => {
    const { role, familyRole } = member.data();
    return member.id !== message.senderId && ['member', 'admin'].includes(role) &&
      (roomId === 'family' || roomRoles.includes(familyRole));
  });
  const payload = JSON.stringify({
    type: 'message',
    title: 'Javier Family Connect',
    body: 'You have a new family message.',
    channel: roomId,
    roomNotification: true
  });

  await Promise.all(eligible.map(async member => {
    const devices = await member.ref.collection('chatPushDevices').get();
    await Promise.all(devices.docs.map(async device => {
      const { endpoint, keys } = device.data();
      if (!isSupportedEndpoint(endpoint)) return;
      try {
        await webPush.sendNotification({ endpoint, keys }, payload, {
          TTL: 300,
          vapidDetails: credentials
        });
      } catch (error) {
        if (error.statusCode === 404 || error.statusCode === 410) {
          // A device can refresh its subscription while the push is in flight.
          await device.ref.delete({ lastUpdateTime: device.updateTime }).catch(() => {});
        } else {
          logger.warn('Chat push delivery failed', { status: error.statusCode || 'unknown' });
        }
      }
    }));
  }));
});
