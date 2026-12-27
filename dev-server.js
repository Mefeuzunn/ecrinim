const http = require('http');
const fs = require('fs');
const path = require('path');
const { exec } = require('child_process');

// Yerel .env.local dosyasını otomatik yükle
const envLocalPath = path.join(__dirname, '.env.local');
if (fs.existsSync(envLocalPath)) {
  const lines = fs.readFileSync(envLocalPath, 'utf8').split('\n');
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eqIdx = trimmed.indexOf('=');
    if (eqIdx === -1) continue;
    const key = trimmed.slice(0, eqIdx).trim();
    let val = trimmed.slice(eqIdx + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (!process.env[key]) {
      process.env[key] = val;
    }
  }
}

const PORT = process.env.PORT || 3000;
const ROOT_DIR = __dirname;

const API_ROUTES = {
  '/api/health': './api/health',
  '/api/push': './api/push',
  '/api/signals': './api/signals',
  '/api/sync': './api/sync',
  '/api/memories': './api/memories'
};

const MIME_TYPES = {
  '.html': 'text/html; charset=UTF-8',
  '.css': 'text/css; charset=UTF-8',
  '.js': 'text/javascript; charset=UTF-8',
  '.mjs': 'text/javascript; charset=UTF-8',
  '.json': 'application/json; charset=UTF-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2'
};

const server = http.createServer(async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');

  let reqPath = decodeURI(req.url.split('?')[0]);

  // API isteklerini yerel sunucusuz fonksiyonlara yönlendir
  if (API_ROUTES[reqPath]) {
    try {
      const handler = require(API_ROUTES[reqPath]);
      await handler(req, res);
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json; charset=UTF-8' });
      res.end(JSON.stringify({ ok: false, error: err.message }));
    }
    return;
  }

  if (reqPath === '/' || reqPath === '') {
    reqPath = '/index.html';
  }

  // api/ veya gizli dosyaların statik olarak servis edilmesini engelle
  if (reqPath.startsWith('/api/') || reqPath.startsWith('/.')) {
    res.writeHead(403);
    res.end('Erişim reddedildi');
    return;
  }

  const filePath = path.join(ROOT_DIR, reqPath);
  if (!filePath.startsWith(ROOT_DIR)) {
    res.writeHead(403);
    res.end('Erişim reddedildi');
    return;
  }

  fs.stat(filePath, (err, stats) => {
    if (err || !stats.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=UTF-8' });
      res.end('Dosya bulunamadı: ' + reqPath);
      return;
    }

    const ext = path.extname(filePath).toLowerCase();
    const contentType = MIME_TYPES[ext] || 'application/octet-stream';

    if (reqPath === '/sw.js') {
      res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    }

    res.writeHead(200, { 'Content-Type': contentType });
    fs.createReadStream(filePath).pipe(res);
  });
});

server.listen(PORT, () => {
  const url = `http://localhost:${PORT}`;
  console.log(`\n======================================================`);
  console.log(`✨ Ecrin'in Galaksisi Yerel Sunucusu Çalışıyor! ✨`);
  console.log(`🚀 Siteye buradan ulaşabilirsin: ${url}`);
  console.log(`======================================================\n`);

  if (process.env.NO_OPEN !== '1') {
    const openCmd = process.platform === 'darwin' ? `open ${url}` : process.platform === 'win32' ? `start ${url}` : `xdg-open ${url}`;
    exec(openCmd, () => {});
  }
});
