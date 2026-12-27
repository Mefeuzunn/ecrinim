const { isDbConfigured, ensureSchema, getSql } = require('./_lib/db');
const { isPushConfigured, getPublicVapidKey } = require('./_lib/push');
const { sendJson, applyCors } = require('./_lib/http');

module.exports = async function handler(req, res) {
  if (req.method === 'OPTIONS') {
    applyCors(res);
    res.statusCode = 204;
    return res.end();
  }

  const dbConfigured = isDbConfigured();
  const pushConfigured = isPushConfigured();
  const vapidPublicKey = getPublicVapidKey();

  const subscriptions = { Efe: 0, Ecrin: 0 };
  let dbHealthy = false;
  let dbError = null;

  if (dbConfigured) {
    try {
      await ensureSchema();
      const sql = getSql();
      const rows = await sql`
        SELECT role, COUNT(*)::int AS cnt
        FROM push_subscriptions
        WHERE active = TRUE
        GROUP BY role
      `;
      for (const row of rows) {
        if (row.role === 'Efe' || row.role === 'Ecrin') {
          subscriptions[row.role] = row.cnt;
        }
      }
      dbHealthy = true;
    } catch (err) {
      dbError = err.message || 'Database connection error';
    }
  }

  return sendJson(res, 200, {
    ok: true,
    dbConfigured,
    dbHealthy,
    dbError,
    pushConfigured,
    vapidPublicKey,
    subscriptions,
    serverTime: new Date().toISOString()
  });
};
