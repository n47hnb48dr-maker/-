'use strict';
// Web Push (VAPID). Works on Android/desktop browsers and on iOS 16.4+ for installed PWAs.
const config = require('../config');
let wp;
const enabled = () => !!(config.vapid.publicKey && config.vapid.privateKey);
async function send(sub, payload) {
  if (!wp) { wp = require('web-push'); wp.setVapidDetails(config.vapid.subject, config.vapid.publicKey, config.vapid.privateKey); }
  return wp.sendNotification({ endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } }, JSON.stringify(payload), { TTL: 3600 });
}
module.exports = { enabled, send };
