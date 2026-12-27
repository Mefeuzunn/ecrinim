const { isDbConfigured, ensureSchema, getSql } = require('./_lib/db');
const { sendPushToRole } = require('./_lib/push');
const {
  sendJson,
  applyCors,
  normalizeRole,
  oppositeRole,
  cleanText,
  readJsonBody,
  checkRateLimit
} = require('./_lib/http');

module.exports = async function handler(req, res) {
  if (req.method === 'OPTIONS') {
    applyCors(res);
    res.statusCode = 204;
    return res.end();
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

    if (req.method === 'GET') {
      const urlObj = new URL(req.url, 'http://localhost');
      const role = normalizeRole(urlObj.searchParams.get('role'));

      const signals = await sql`
        SELECT id, sender, recipient, message, signal_type, delivered_count, read_at, replied_at, created_at
        FROM love_signals
        ORDER BY created_at DESC
        LIMIT 40
      `;

      const countRes = await sql`SELECT COUNT(*)::int AS total FROM love_signals`;
      let unread = 0;
      if (role) {
        const unreadRes = await sql`
          SELECT COUNT(*)::int AS cnt
          FROM love_signals
          WHERE recipient = ${role} AND read_at IS NULL
        `;
        unread = unreadRes[0] ? unreadRes[0].cnt : 0;
      }

      return sendJson(res, 200, {
        ok: true,
        signals,
        totalCount: countRes[0] ? countRes[0].total : signals.length,
        unreadCount: unread
      });
    }

    if (req.method === 'POST') {
      const body = await readJsonBody(req);
      const sender = normalizeRole(body.sender);
      const message = cleanText(body.message || '', 280);
      const signalType = cleanText(body.signalType || 'love', 30);

      if (!sender) {
        return sendJson(res, 400, { ok: false, error: 'Geçerli gönderen (Efe/Ecrin) gerekli' });
      }
      if (!message) {
        return sendJson(res, 400, { ok: false, error: 'Mesaj boş olamaz' });
      }

      if (!checkRateLimit(`signal:${sender}`, 15, 60000)) {
        return sendJson(res, 429, { ok: false, error: 'Çok hızlı gönderim yapıldı, birkaç saniye bekle.' });
      }

      const recipient = oppositeRole(sender);

      const inserted = await sql`
        INSERT INTO love_signals (sender, recipient, message, signal_type)
        VALUES (${sender}, ${recipient}, ${message}, ${signalType})
        RETURNING id, sender, recipient, message, signal_type, delivered_count, read_at, replied_at, created_at
      `;
      const signal = inserted[0];

      // Karşı tarafın telefonlarına GERÇEK Web Push gönder (kesinlikle sadece recipient rolüne)
      const pushTitle = sender === 'Efe'
        ? "❤️ Efe'den Sevgi Sinyali!"
        : "💖 Ecrin'den Sevgi Sinyali!";

      const delivery = await sendPushToRole(recipient, {
        title: pushTitle,
        body: message,
        tag: `love-signal-${signal.id}`,
        url: '/#love',
        type: 'love',
        sender,
        signalId: signal.id,
        actions: [
          { action: 'reply-love', title: '💓 Ben de Seni Seviyorum!' },
          { action: 'open-app', title: '✨ Evrenimizi Aç' }
        ]
      });

      if (delivery.delivered > 0) {
        await sql`
          UPDATE love_signals
          SET delivered_count = ${delivery.delivered}
          WHERE id = ${signal.id}
        `;
        signal.delivered_count = delivery.delivered;
      }

      return sendJson(res, 200, {
        ok: true,
        signal,
        delivery
      });
    }

    if (req.method === 'PATCH') {
      const body = await readJsonBody(req);
      const action = cleanText(body.action || 'mark-read', 32);
      const role = normalizeRole(body.role);

      if (action === 'mark-read' && role) {
        await sql`
          UPDATE love_signals
          SET read_at = NOW()
          WHERE recipient = ${role} AND read_at IS NULL
        `;
        return sendJson(res, 200, { ok: true, markedRead: true });
      }

      if (action === 'mark-replied' && body.signalId) {
        const id = parseInt(body.signalId, 10);
        if (!Number.isNaN(id)) {
          await sql`
            UPDATE love_signals
            SET read_at = COALESCE(read_at, NOW()), replied_at = NOW()
            WHERE id = ${id}
          `;
        }
        return sendJson(res, 200, { ok: true, markedReplied: true });
      }

      return sendJson(res, 400, { ok: false, error: 'Geçersiz PATCH işlemi' });
    }

    return sendJson(res, 405, { ok: false, error: 'Method Not Allowed' });
  } catch (err) {
    console.error('api/signals error:', err);
    return sendJson(res, 500, { ok: false, error: err.message || 'Sunucu hatası' });
  }
};
