const { createHmac } = require('node:crypto');

function iceServersFor(uid, maxCallSeconds) {
  const servers = [{ urls: 'stun:stun.l.google.com:19302' }];
  const urls = (process.env.TURN_URLS || '').split(',').map(url => url.trim())
    .filter(url => /^turns?:[^\s]+$/.test(url));
  const secret = process.env.TURN_SHARED_SECRET;
  if (urls.length && secret) {
    const username = `${Math.floor(Date.now() / 1000) + maxCallSeconds + 300}:${uid}`;
    const credential = createHmac('sha1', secret).update(username).digest('base64');
    servers.push({ urls, username, credential });
  }
  return servers;
}

module.exports = { iceServersFor };
