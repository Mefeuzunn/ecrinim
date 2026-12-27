const { getSql, ensureSchema, isDbConfigured } = require('./db');

let webpushModule = null;
let vapidConfigured = false;

function getVapidConfig() {
  return {
    publicKey: (process.env.VAPID_PUBLIC_KEY || '').trim(),
    privateKey: (process.env.VAPID_PRIVATE_KEY || '').trim(),
    subject: (process.env.VAPID_SUBJECT || 'mailto:ecrinim@ecrinim-omega.vercel.app').trim()
  };
}

function isPushConfigured() {
  const { publicKey, privateKey } = getVapidConfig();
  return Boolean(publicKey && privateKey);
}

function getPublicVapidKey() {
  return getVapidConfig().publicKey || null;
}

async function getWebPush() {
  if (!webpushModule) {
    const mod = await import('web-push');
    webpushModule = mod.default || mod;
  }
  if (!vapidConfigured && isPushConfigured()) {
    const { publicKey, privateKey, subject } = getVapidConfig();
    webpushModule.setVapidDetails(subject, publicKey, privateKey);
    vapidConfigured = true;
  }
  return webpushModule;
}

async function deliverToSubscriptions(rows, payload) {
  if (!isPushConfigured()) {
    return {
      configured: false,
      delivered: 0,
      failed: 0,
      pruned: 0,
      totalTargets: rows.length
    };
  }

  const webpush = await getWebPush();
  const sql = getSql();
  const serialized = JSON.stringify({
    title: payload.title || '❤️ Ecrin & Efe',
    body: payload.body || 'Sana yeni bir sevgi sinyali geldi! 💖',
    icon: payload.icon || '/apple-touch-icon.png',
    badge: payload.badge || '/assets/icons/favicon-32x32.png',
    tag: payload.tag || `ecrinim-${Date.now()}`,
    url: payload.url || '/#love',
    type: payload.type || 'love',
    sender: payload.sender || '',
    recipient: payload.recipient || '',
    signalId: payload.signalId || null,
    timestamp: Date.now(),
    actions: payload.actions || undefined
  });

  let delivered = 0;
  let failed = 0;
  let pruned = 0;

  await Promise.all(
    rows.map(async (row) => {
      const subscription = {
        endpoint: row.endpoint,
        keys: {
          p256dh: row.p256dh,
          auth: row.auth
        }
      };

      try {
        await webpush.sendNotification(subscription, serialized, {
          TTL: 86400,
          urgency: 'high'
        });
        delivered += 1;
      } catch (err) {
        const statusCode = err && err.statusCode ? err.statusCode : 0;
        if (statusCode === 404 || statusCode === 410) {
          pruned += 1;
          try {
            await sql`
              UPDATE push_subscriptions
              SET active = FALSE, updated_at = NOW()
              WHERE id = ${row.id}
            `;
          } catch (_) {}
        } else {
          failed += 1;
          console.error('Web Push delivery error:', statusCode, err.message || err);
        }
      }
    })
  );

  return {
    configured: true,
    delivered,
    failed,
    pruned,
    totalTargets: rows.length
  };
}

async function sendPushToRole(targetRole, payload) {
  if (!isDbConfigured()) {
    return { configured: false, delivered: 0, failed: 0, pruned: 0, totalTargets: 0 };
  }
  await ensureSchema();
  const sql = getSql();
  const rows = await sql`
    SELECT id, device_id, endpoint, p256dh, auth
    FROM push_subscriptions
    WHERE role = ${targetRole} AND active = TRUE
  `;
  return deliverToSubscriptions(rows, { ...payload, recipient: targetRole });
}

async function sendPushToDevice(deviceId, payload) {
  if (!isDbConfigured()) {
    return { configured: false, delivered: 0, failed: 0, pruned: 0, totalTargets: 0 };
  }
  await ensureSchema();
  const sql = getSql();
  const rows = await sql`
    SELECT id, device_id, endpoint, p256dh, auth
    FROM push_subscriptions
    WHERE device_id = ${deviceId} AND active = TRUE
  `;
  return deliverToSubscriptions(rows, payload);
}

module.exports = {
  isPushConfigured,
  getPublicVapidKey,
  sendPushToRole,
  sendPushToDevice
};
