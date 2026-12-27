const { isDbConfigured, ensureSchema, getSql } = require('./_lib/db');
const { sendPushToRole } = require('./_lib/push');
const {
  sendJson,
  applyCors,
  normalizeRole,
  oppositeRole,
  cleanText,
  readJsonBody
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
      memories: []
    });
  }

  try {
    await ensureSchema();
    const sql = getSql();

    if (req.method === 'GET') {
      const memories = await sql`
        SELECT id, title, subtitle, image_data, taken_date, created_by, created_at
        FROM shared_memories
        ORDER BY created_at DESC
        LIMIT 30
      `;
      return sendJson(res, 200, { ok: true, dbConfigured: true, memories });
    }

    if (req.method === 'POST') {
      const body = await readJsonBody(req);
      const role = normalizeRole(body.role);
      const title = cleanText(body.title || '', 100);
      const subtitle = cleanText(body.subtitle || '', 220);
      const takenDate = cleanText(body.takenDate || '', 30);
      const imageData = typeof body.imageData === 'string' ? body.imageData.trim() : '';

      if (!role) {
        return sendJson(res, 400, { ok: false, error: 'Geçerli rol gerekli' });
      }
      if (!title) {
        return sendJson(res, 400, { ok: false, error: 'Fotoğraf başlığı gerekli' });
      }
      if (!imageData || !/^data:image\/(jpeg|jpg|png|webp);base64,/.test(imageData)) {
        return sendJson(res, 400, { ok: false, error: 'Geçerli bir fotoğraf dosyası seçmelisin' });
      }
      if (imageData.length > 1800000) {
        return sendJson(res, 413, { ok: false, error: 'Fotoğraf boyutu çok büyük' });
      }

      const rows = await sql`
        INSERT INTO shared_memories (title, subtitle, image_data, taken_date, created_by)
        VALUES (${title}, ${subtitle}, ${imageData}, ${takenDate}, ${role})
        RETURNING id, title, subtitle, image_data, taken_date, created_by, created_at
      `;

      const partner = oppositeRole(role);
      const delivery = await sendPushToRole(partner, {
        title: `📸 ${role} galerimize yeni bir anı ekledi!`,
        body: subtitle ? `${title} — ${subtitle}` : title,
        tag: `memory-${rows[0].id}`,
        url: '/#gallery',
        type: 'memory',
        sender: role
      });

      return sendJson(res, 200, { ok: true, memory: rows[0], delivery });
    }

    if (req.method === 'DELETE') {
      const body = await readJsonBody(req);
      const id = parseInt(body.id, 10);
      if (Number.isNaN(id)) {
        return sendJson(res, 400, { ok: false, error: 'Geçersiz anı ID' });
      }
      await sql`DELETE FROM shared_memories WHERE id = ${id}`;
      return sendJson(res, 200, { ok: true, deleted: id });
    }

    return sendJson(res, 405, { ok: false, error: 'Method Not Allowed' });
  } catch (err) {
    if (err && err.message === 'PAYLOAD_TOO_LARGE') {
      return sendJson(res, 413, { ok: false, error: 'Fotoğraf boyutu çok büyük' });
    }
    console.error('api/memories error:', err);
    return sendJson(res, 500, { ok: false, error: err.message || 'Sunucu hatası' });
  }
};
