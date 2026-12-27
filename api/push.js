const { isDbConfigured, ensureSchema, getSql } = require('./_lib/db');
const { isPushConfigured, getPublicVapidKey, sendPushToDevice } = require('./_lib/push');
const { sendJson, applyCors, normalizeRole, cleanText, readJsonBody } = require('./_lib/http');

module.exports = async function handler(req, res) {
  if (req.method === 'OPTIONS') {
    applyCors(res);
    res.statusCode = 204;
    return res.end();
  }

  if (req.method === 'GET') {
    return sendJson(res, 200, {
      ok: true,
      dbConfigured: isDbConfigured(),
      pushConfigured: isPushConfigured(),
      vapidPublicKey: getPublicVapidKey()
    });
  }

  if (!isDbConfigured()) {
    return sendJson(res, 503, {
      ok: false,
      code: 'DB_NOT_CONFIGURED',
      error: 'Veritabanı (DATABASE_URL) henüz tanımlanmamış.'
    });
  }

  try {
    await ensureSchema();
    const sql = getSql();
    const body = await readJsonBody(req);

    if (req.method === 'DELETE') {
      const deviceId = cleanText(body.deviceId || '', 120);
      if (!deviceId) {
        return sendJson(res, 400, { ok: false, error: 'deviceId gerekli' });
      }
      await sql`
        UPDATE push_subscriptions
        SET active = FALSE, updated_at = NOW()
        WHERE device_id = ${deviceId}
      `;
      return sendJson(res, 200, { ok: true, unsubscribed: true });
    }

    if (req.method !== 'POST') {
      return sendJson(res, 405, { ok: false, error: 'Method Not Allowed' });
    }

    const action = cleanText(body.action || 'subscribe', 32);
    const deviceId = cleanText(body.deviceId || '', 120);
    const role = normalizeRole(body.role);

    if (!deviceId) {
      return sendJson(res, 400, { ok: false, error: 'deviceId gerekli' });
    }

    // 1. Cihaz Rolü Değişikliği (Aboneliği anında yeni role geçirir -> self-echo imkansız)
    if (action === 'switch-role') {
      if (!role) {
        return sendJson(res, 400, { ok: false, error: 'Geçerli bir rol (Efe/Ecrin) gerekli' });
      }
      await sql`
        UPDATE push_subscriptions
        SET role = ${role}, last_seen_at = NOW(), updated_at = NOW()
        WHERE device_id = ${deviceId}
      `;
      return sendJson(res, 200, { ok: true, role, updated: true });
    }

    // 2. Bu Cihaza Gerçek Sunucu İmzalı Web Push Testi
    if (action === 'test') {
      if (!isPushConfigured()) {
        return sendJson(res, 503, {
          ok: false,
          code: 'PUSH_NOT_CONFIGURED',
          error: 'Sunucuda VAPID anahtarları henüz tanımlı değil.'
        });
      }
      const delivery = await sendPushToDevice(deviceId, {
        title: '❤️ Gerçek Kilit Ekranı Testi Başarılı!',
        body: 'Harika! Uygulama tamamen kapalıyken bile sevgilinden gelen bildirimler bu cihaza ulaşacak ✨',
        tag: `ecrinim-test-${Date.now()}`,
        url: '/#love',
        type: 'test'
      });
      return sendJson(res, 200, { ok: true, delivery });
    }

    // 3. Yeni Web Push Aboneliği Kaydı / Güncelleme
    if (!role) {
      return sendJson(res, 400, { ok: false, error: 'Geçerli bir rol (Efe/Ecrin) gerekli' });
    }

    const sub = body.subscription || {};
    const endpoint = cleanText(sub.endpoint || '', 2000);
    const p256dh = cleanText((sub.keys && sub.keys.p256dh) || '', 500);
    const auth = cleanText((sub.keys && sub.keys.auth) || '', 500);

    if (!endpoint || !p256dh || !auth) {
      return sendJson(res, 400, { ok: false, error: 'Geçersiz PushSubscription verisi' });
    }

    const userAgent = cleanText(body.userAgent || req.headers['user-agent'] || '', 300);
    const platform = cleanText(body.platform || 'web', 60);

    // Aynı endpoint başka bir device_id ile kayıtlıysa temizle ki çift bildirim gitmesin
    await sql`
      DELETE FROM push_subscriptions
      WHERE endpoint = ${endpoint} AND device_id <> ${deviceId}
    `;

    await sql`
      INSERT INTO push_subscriptions (
        device_id, role, endpoint, p256dh, auth, user_agent, platform, active, last_seen_at, updated_at
      )
      VALUES (
        ${deviceId}, ${role}, ${endpoint}, ${p256dh}, ${auth}, ${userAgent}, ${platform}, TRUE, NOW(), NOW()
      )
      ON CONFLICT (device_id)
      DO UPDATE SET
        role = EXCLUDED.role,
        endpoint = EXCLUDED.endpoint,
        p256dh = EXCLUDED.p256dh,
        auth = EXCLUDED.auth,
        user_agent = EXCLUDED.user_agent,
        platform = EXCLUDED.platform,
        active = TRUE,
        last_seen_at = NOW(),
        updated_at = NOW()
    `;

    return sendJson(res, 200, {
      ok: true,
      subscribed: true,
      role,
      deviceId
    });
  } catch (err) {
    console.error('api/push error:', err);
    return sendJson(res, 500, { ok: false, error: err.message || 'Sunucu hatası' });
  }
};
