const webPush = require('web-push');

const pushHosts = new Set([
  'fcm.googleapis.com', 'updates.push.services.mozilla.com', 'web.push.apple.com'
]);

function supportedEndpoint(endpoint) {
  try {
    const url = new URL(endpoint);
    return url.protocol === 'https:' && !url.username && !url.password && !url.port &&
      (pushHosts.has(url.hostname) || /^[a-z0-9-]+\.notify\.windows\.com$/.test(url.hostname));
  } catch {
    return false;
  }
}

function getVapidDetails() {
  return {
    publicKey: process.env.VAPID_PUBLIC_KEY,
    privateKey: process.env.VAPID_PRIVATE_KEY,
    subject: process.env.VAPID_SUBJECT || 'mailto:family@javierconnect.app'
  };
}

async function notifyDevice(device, payload, vapidDetails, ttl = 300, urgency = "normal") {
  const { endpoint, keys } = device.data();
  if (!supportedEndpoint(endpoint)) {
    console.warn('Push skipped: unsupported endpoint provider');
    return false;
  }
  try {
    await webPush.sendNotification({ endpoint, keys }, payload, {
      TTL: ttl, urgency, timeout: 5000, vapidDetails
    });
    return true;
  } catch (error) {
    if (error.statusCode === 404 || error.statusCode === 410) {
      await device.ref.delete({ lastUpdateTime: device.updateTime }).catch(() => {});
    } else {
      console.warn('Push delivery failed', error.statusCode || 'unknown');
    }
    return false;
  }
}

module.exports = { supportedEndpoint, getVapidDetails, notifyDevice };
