const VALID_ROLES = new Set(['Efe', 'Ecrin']);

// Basit bellek-içi hız sınırlayıcı (spam koruması)
const rateBuckets = new Map();

function applyCors(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Device-Id');
  res.setHeader('Cache-Control', 'no-store, max-age=0');
}

function sendJson(res, statusCode, payload) {
  applyCors(res);
  res.statusCode = statusCode;
  res.setHeader('Content-Type', 'application/json; charset=UTF-8');
  res.end(JSON.stringify(payload));
}

function normalizeRole(role) {
  if (typeof role !== 'string') return null;
  const trimmed = role.trim();
  return VALID_ROLES.has(trimmed) ? trimmed : null;
}

function oppositeRole(role) {
  return role === 'Efe' ? 'Ecrin' : 'Efe';
}

function cleanText(val, maxLen = 500) {
  if (typeof val !== 'string') return '';
  return val.replace(/\u0000/g, '').trim().slice(0, maxLen);
}

async function readJsonBody(req) {
  if (req.body && typeof req.body === 'object') {
    return req.body;
  }
  if (typeof req.body === 'string' && req.body.length > 0) {
    try {
      return JSON.parse(req.body);
    } catch (_) {
      return {};
    }
  }
  return new Promise((resolve, reject) => {
    let raw = '';
    const MAX_BYTES = 2.5 * 1024 * 1024; // 2.5 MB (fotoğraf yüklemeleri için yeterli)
    req.on('data', (chunk) => {
      raw += chunk;
      if (raw.length > MAX_BYTES) {
        reject(new Error('PAYLOAD_TOO_LARGE'));
      }
    });
    req.on('end', () => {
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch (_) {
        resolve({});
      }
    });
    req.on('error', reject);
  });
}

function checkRateLimit(key, limit = 20, windowMs = 60000) {
  const now = Date.now();
  const entry = rateBuckets.get(key);
  if (!entry || now > entry.resetAt) {
    rateBuckets.set(key, { count: 1, resetAt: now + windowMs });
    return true;
  }
  if (entry.count >= limit) {
    return false;
  }
  entry.count += 1;
  return true;
}

module.exports = {
  applyCors,
  sendJson,
  normalizeRole,
  oppositeRole,
  cleanText,
  readJsonBody,
  checkRateLimit
};
