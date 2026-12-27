const { isDbConfigured, ensureSchema, getSql } = require('./_lib/db');
const { isPushConfigured, getPublicVapidKey, sendPushToRole } = require('./_lib/push');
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
    return sendJson(res, 200, {
      ok: true,
      dbConfigured: false,
      pushConfigured: isPushConfigured(),
      vapidPublicKey: getPublicVapidKey(),
      serverTime: new Date().toISOString()
    });
  }

  try {
    await ensureSchema();
    const sql = getSql();

    if (req.method === 'GET') {
      const urlObj = new URL(req.url, 'http://localhost');
      const role = normalizeRole(urlObj.searchParams.get('role')) || 'Efe';
      const deviceId = cleanText(urlObj.searchParams.get('deviceId') || '', 120);
      const partnerRole = oppositeRole(role);

      // Bu cihazın son görülme zamanını güncelle
      if (deviceId) {
        await sql`
          UPDATE push_subscriptions
          SET last_seen_at = NOW()
          WHERE device_id = ${deviceId}
        `.catch(() => {});
      }

      const [
        subStats,
        statuses,
        signals,
        totalSignalsRes,
        notes,
        dreams,
        events,
        wishes,
        memoriesMeta
      ] = await Promise.all([
        sql`
          SELECT role, COUNT(*)::int AS active_count, MAX(last_seen_at) AS last_seen_at
          FROM push_subscriptions
          WHERE active = TRUE
          GROUP BY role
        `,
        sql`
          SELECT role, mood_emoji, mood_label, status_note, updated_at
          FROM partner_status
        `,
        sql`
          SELECT id, sender, recipient, message, signal_type, delivered_count, read_at, replied_at, created_at
          FROM love_signals
          ORDER BY created_at DESC
          LIMIT 30
        `,
        sql`SELECT COUNT(*)::int AS total FROM love_signals`,
        sql`
          SELECT id, author, title, content, color_theme, pinned, loved_by_partner, created_at
          FROM shared_notes
          ORDER BY pinned DESC, created_at DESC
          LIMIT 40
        `,
        sql`
          SELECT id, text, done, created_by, completed_by, completed_at, created_at
          FROM shared_dreams
          ORDER BY done ASC, id ASC
        `,
        sql`
          SELECT id, title, event_date, icon, created_by, created_at
          FROM shared_events
          ORDER BY event_date ASC
        `,
        sql`
          SELECT id, text, author, created_at
          FROM shared_wishes
          ORDER BY created_at DESC
          LIMIT 30
        `,
        sql`
          SELECT id, title, subtitle, taken_date, created_by, created_at
          FROM shared_memories
          ORDER BY created_at DESC
          LIMIT 25
        `
      ]);

      const pushStatus = {
        Efe: { activeCount: 0, lastSeenAt: null },
        Ecrin: { activeCount: 0, lastSeenAt: null }
      };
      for (const row of subStats) {
        if (pushStatus[row.role]) {
          pushStatus[row.role] = {
            activeCount: row.active_count,
            lastSeenAt: row.last_seen_at
          };
        }
      }

      const statusMap = {};
      for (const s of statuses) {
        statusMap[s.role] = s;
      }

      const unreadSignals = signals.filter(
        (s) => s.recipient === role && !s.read_at
      );

      return sendJson(res, 200, {
        ok: true,
        dbConfigured: true,
        pushConfigured: isPushConfigured(),
        vapidPublicKey: getPublicVapidKey(),
        serverTime: new Date().toISOString(),
        role,
        partnerRole,
        pushStatus,
        statuses: statusMap,
        signals,
        unreadSignals,
        totalSignalCount: totalSignalsRes[0] ? totalSignalsRes[0].total : signals.length,
        notes,
        dreams,
        events,
        wishes,
        memoriesCount: memoriesMeta.length
      });
    }

    if (req.method !== 'POST') {
      return sendJson(res, 405, { ok: false, error: 'Method Not Allowed' });
    }

    const body = await readJsonBody(req);
    const type = cleanText(body.type || '', 32);
    const role = normalizeRole(body.role);

    if (!role) {
      return sendJson(res, 400, { ok: false, error: 'Geçerli bir rol (Efe/Ecrin) gerekli' });
    }

    const partner = oppositeRole(role);

    // 1. CANLI DURUM & RUH HALİ GÜNCELLEME
    if (type === 'status') {
      const moodEmoji = cleanText(body.moodEmoji || '💖', 12);
      const moodLabel = cleanText(body.moodLabel || 'Seni Düşünüyorum', 80);
      const statusNote = cleanText(body.statusNote || '', 180);
      const notifyPartner = body.notifyPartner !== false;

      const updated = await sql`
        INSERT INTO partner_status (role, mood_emoji, mood_label, status_note, updated_at)
        VALUES (${role}, ${moodEmoji}, ${moodLabel}, ${statusNote}, NOW())
        ON CONFLICT (role)
        DO UPDATE SET
          mood_emoji = EXCLUDED.mood_emoji,
          mood_label = EXCLUDED.mood_label,
          status_note = EXCLUDED.status_note,
          updated_at = NOW()
        RETURNING role, mood_emoji, mood_label, status_note, updated_at
      `;

      let delivery = null;
      if (notifyPartner && checkRateLimit(`status-push:${role}`, 10, 60000)) {
        const pushBody = statusNote
          ? `${moodEmoji} ${moodLabel}: "${statusNote}"`
          : `${moodEmoji} Şu an: ${moodLabel}`;
        delivery = await sendPushToRole(partner, {
          title: `${moodEmoji} ${role} durumunu güncelledi`,
          body: pushBody,
          tag: `status-${role}`,
          url: '/#space',
          type: 'status',
          sender: role
        });
      }

      return sendJson(res, 200, { ok: true, status: updated[0], delivery });
    }

    // 2. ORTAK AŞK PANOSU / GÜNLÜK NOTLAR
    if (type === 'note-create') {
      const title = cleanText(body.title || '', 80);
      const content = cleanText(body.content || '', 600);
      const colorTheme = ['rose', 'gold', 'violet', 'nebula'].includes(body.colorTheme)
        ? body.colorTheme
        : 'rose';

      if (!content) {
        return sendJson(res, 400, { ok: false, error: 'Not içeriği boş olamaz' });
      }

      const rows = await sql`
        INSERT INTO shared_notes (author, title, content, color_theme)
        VALUES (${role}, ${title}, ${content}, ${colorTheme})
        RETURNING id, author, title, content, color_theme, pinned, loved_by_partner, created_at
      `;

      const delivery = await sendPushToRole(partner, {
        title: `💌 ${role} ortak panoya yeni bir not bıraktı!`,
        body: title ? `${title} — ${content.slice(0, 100)}` : content.slice(0, 120),
        tag: `note-${rows[0].id}`,
        url: '/#space',
        type: 'note',
        sender: role
      });

      return sendJson(res, 200, { ok: true, note: rows[0], delivery });
    }

    if (type === 'note-love') {
      const id = parseInt(body.id, 10);
      if (Number.isNaN(id)) return sendJson(res, 400, { ok: false, error: 'Geçersiz not ID' });

      const rows = await sql`
        UPDATE shared_notes
        SET loved_by_partner = NOT loved_by_partner
        WHERE id = ${id}
        RETURNING id, author, title, content, color_theme, pinned, loved_by_partner, created_at
      `;
      if (rows[0] && rows[0].loved_by_partner && rows[0].author !== role) {
        await sendPushToRole(rows[0].author, {
          title: `❤️ ${role} notunu kalpledi!`,
          body: `"${rows[0].content.slice(0, 90)}"`,
          tag: `note-love-${id}`,
          url: '/#space',
          type: 'note-love',
          sender: role
        });
      }
      return sendJson(res, 200, { ok: true, note: rows[0] || null });
    }

    if (type === 'note-delete') {
      const id = parseInt(body.id, 10);
      if (Number.isNaN(id)) return sendJson(res, 400, { ok: false, error: 'Geçersiz not ID' });
      await sql`DELETE FROM shared_notes WHERE id = ${id}`;
      return sendJson(res, 200, { ok: true, deleted: id });
    }

    // 3. ORTAK HAYAL LİSTESİ (BUCKET LIST)
    if (type === 'dream-create') {
      const text = cleanText(body.text || '', 200);
      if (!text) return sendJson(res, 400, { ok: false, error: 'Hayal metni boş olamaz' });

      const rows = await sql`
        INSERT INTO shared_dreams (text, done, created_by)
        VALUES (${text}, FALSE, ${role})
        RETURNING id, text, done, created_by, completed_by, completed_at, created_at
      `;

      const delivery = await sendPushToRole(partner, {
        title: `🌠 ${role} yeni bir ortak hayal ekledi!`,
        body: `"${text}"`,
        tag: `dream-${rows[0].id}`,
        url: '/#dreams',
        type: 'dream',
        sender: role
      });

      return sendJson(res, 200, { ok: true, dream: rows[0], delivery });
    }

    if (type === 'dream-toggle') {
      const id = parseInt(body.id, 10);
      const done = Boolean(body.done);
      if (Number.isNaN(id)) return sendJson(res, 400, { ok: false, error: 'Geçersiz hayal ID' });

      const rows = await sql`
        UPDATE shared_dreams
        SET
          done = ${done},
          completed_by = ${done ? role : null},
          completed_at = ${done ? new Date().toISOString() : null}
        WHERE id = ${id}
        RETURNING id, text, done, created_by, completed_by, completed_at, created_at
      `;

      let delivery = null;
      if (done && rows[0]) {
        delivery = await sendPushToRole(partner, {
          title: `🎉 Bir hayalimiz daha gerçek oldu!`,
          body: `${role} tamamladı: "${rows[0].text}" ✨`,
          tag: `dream-done-${id}`,
          url: '/#dreams',
          type: 'dream-done',
          sender: role
        });
      }

      return sendJson(res, 200, { ok: true, dream: rows[0] || null, delivery });
    }

    if (type === 'dream-delete') {
      const id = parseInt(body.id, 10);
      if (Number.isNaN(id)) return sendJson(res, 400, { ok: false, error: 'Geçersiz hayal ID' });
      await sql`DELETE FROM shared_dreams WHERE id = ${id}`;
      return sendJson(res, 200, { ok: true, deleted: id });
    }

    // 4. ÖZEL GÜNLER & GERİ SAYIM HATIRLATMALARI
    if (type === 'event-create') {
      const title = cleanText(body.title || '', 100);
      const eventDate = cleanText(body.eventDate || '', 20);
      const icon = cleanText(body.icon || '✨', 12);

      if (!title || !/^\d{4}-\d{2}-\d{2}$/.test(eventDate)) {
        return sendJson(res, 400, { ok: false, error: 'Başlık ve geçerli tarih (YYYY-MM-DD) gerekli' });
      }

      const rows = await sql`
        INSERT INTO shared_events (title, event_date, icon, created_by)
        VALUES (${title}, ${eventDate}, ${icon}, ${role})
        RETURNING id, title, event_date, icon, created_by, created_at
      `;

      const delivery = await sendPushToRole(partner, {
        title: `${icon} ${role} yeni bir özel gün ekledi!`,
        body: `${title} (${eventDate}) takvimimize kaydedildi ✨`,
        tag: `event-${rows[0].id}`,
        url: '/#space',
        type: 'event',
        sender: role
      });

      return sendJson(res, 200, { ok: true, event: rows[0], delivery });
    }

    if (type === 'event-remind') {
      const title = cleanText(body.title || 'Özel Günümüz', 100);
      const daysText = cleanText(body.daysText || '', 60);
      const icon = cleanText(body.icon || '🗓️', 12);

      const delivery = await sendPushToRole(partner, {
        title: `${icon} ${role} sana özel günümüzü hatırlattı!`,
        body: `${title} — ${daysText || 'Sabırsızlıkla bekliyorum 💖'}`,
        tag: `event-remind-${Date.now()}`,
        url: '/#space',
        type: 'event-remind',
        sender: role
      });

      return sendJson(res, 200, { ok: true, delivery });
    }

    if (type === 'event-delete') {
      const id = parseInt(body.id, 10);
      if (Number.isNaN(id)) return sendJson(res, 400, { ok: false, error: 'Geçersiz etkinlik ID' });
      await sql`DELETE FROM shared_events WHERE id = ${id}`;
      return sendJson(res, 200, { ok: true, deleted: id });
    }

    // 5. GALAKSİ KAYAN YILDIZ DİLEĞİ
    if (type === 'wish-create') {
      const text = cleanText(body.text || '', 220);
      if (!text) return sendJson(res, 400, { ok: false, error: 'Dilek boş olamaz' });

      const rows = await sql`
        INSERT INTO shared_wishes (text, author)
        VALUES (${text}, ${role})
        RETURNING id, text, author, created_at
      `;

      const delivery = await sendPushToRole(partner, {
        title: `🌠 ${role} galaksimize bir dilek fırlattı!`,
        body: `"${text}"`,
        tag: `wish-${rows[0].id}`,
        url: '/',
        type: 'wish',
        sender: role
      });

      return sendJson(res, 200, { ok: true, wish: rows[0], delivery });
    }

    return sendJson(res, 400, { ok: false, error: 'Bilinmeyen işlem türü' });
  } catch (err) {
    console.error('api/sync error:', err);
    return sendJson(res, 500, { ok: false, error: err.message || 'Sunucu hatası' });
  }
};
