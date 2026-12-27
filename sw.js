const CACHE_NAME = 'ecrin-universe-v20';

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

// Network-First Stratejisi: API istekleri asla önbelleklenmez
self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  if (url.pathname.startsWith('/api/')) {
    return;
  }

  event.respondWith(
    fetch(req)
      .then((networkRes) => {
        if (networkRes && networkRes.status === 200 && url.origin === self.location.origin) {
          const clone = networkRes.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(req, clone)).catch(() => {});
        }
        return networkRes;
      })
      .catch(() => caches.match(req))
  );
});

// 💓 GERÇEK ARKA PLAN WEB PUSH BİLDİRİM YÖNETİCİSİ (KİLİT EKRANI + ÖN PLAN)
self.addEventListener('push', (event) => {
  let data = {
    title: '❤️ Ecrin & Efe',
    body: 'Seni çok seviyorum! Kalbim şu an senin için çarpıyor... 💖',
    icon: '/apple-touch-icon.png',
    badge: '/assets/icons/favicon-32x32.png',
    tag: 'love-signal',
    url: '/#love',
    type: 'love',
    sender: '',
    recipient: '',
    signalId: null,
    actions: undefined
  };

  if (event.data) {
    try {
      const parsed = event.data.json();
      data = Object.assign(data, parsed);
    } catch (_) {
      const txt = event.data.text();
      if (txt) data.body = txt;
    }
  }

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((windowClients) => {
      // Açık tüm uygulama pencerelerine anında haber ver
      let hasFocusedClient = false;
      for (const client of windowClients) {
        if (client.focused || client.visibilityState === 'visible') {
          hasFocusedClient = true;
        }
        try {
          client.postMessage({
            type: 'PUSH_RECEIVED',
            payload: data
          });
        } catch (_) {}
      }

      // Test bildirimlerini veya uygulama arka planda/kilitliyken gelen her bildirimi sistemde göster
      const shouldShowBanner = data.type === 'test' || !hasFocusedClient;
      if (!shouldShowBanner) {
        return;
      }

      const options = {
        body: data.body,
        icon: data.icon || '/apple-touch-icon.png',
        badge: data.badge || '/assets/icons/favicon-32x32.png',
        vibrate: [200, 90, 220, 100, 320],
        tag: data.tag || `ecrinim-${Date.now()}`,
        renotify: true,
        requireInteraction: data.type === 'love',
        data: {
          url: data.url || '/#love',
          type: data.type,
          sender: data.sender,
          recipient: data.recipient,
          signalId: data.signalId
        }
      };

      if (Array.isArray(data.actions) && data.actions.length > 0) {
        options.actions = data.actions;
      }

      return self.registration.showNotification(data.title, options);
    })
  );
});

// Bildirime veya Hızlı Yanıt Butonuna Tıklanınca
self.addEventListener('notificationclick', (event) => {
  event.notification.close();

  const notifData = event.notification.data || {};
  const targetUrl = notifData.url || '/#love';

  // Bildirim üzerinden doğrudan "Ben de Seni Seviyorum!" hızlı yanıtı
  if (event.action === 'reply-love' && notifData.recipient) {
    event.waitUntil(
      (async () => {
        try {
          await fetch('/api/signals', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              sender: notifData.recipient,
              message: 'Ben de seni sonsuz bir aşkla çok seviyorum birtanem! 💓',
              signalType: 'reply'
            })
          });
          if (notifData.signalId) {
            await fetch('/api/signals', {
              method: 'PATCH',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                action: 'mark-replied',
                signalId: notifData.signalId
              })
            });
          }
          await self.registration.showNotification('💓 Karşılık Gönderildi!', {
            body: `${notifData.sender || 'Sevgiline'} "Ben de seni çok seviyorum!" sinyali iletildi ✨`,
            icon: '/apple-touch-icon.png',
            badge: '/assets/icons/favicon-32x32.png',
            tag: 'reply-confirmed',
            data: { url: '/#love' }
          });
        } catch (_) {
          if (self.clients.openWindow) {
            await self.clients.openWindow('/#love');
          }
        }
      })()
    );
    return;
  }

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((windowClients) => {
      for (const client of windowClients) {
        if ('focus' in client) {
          try {
            client.postMessage({ type: 'NAVIGATE_HASH', url: targetUrl });
          } catch (_) {}
          return client.focus();
        }
      }
      if (self.clients.openWindow) {
        return self.clients.openWindow(targetUrl);
      }
    })
  );
});

// Tarayıcı push anahtarını yenilediğinde açık istemcilere haber ver
self.addEventListener('pushsubscriptionchange', (event) => {
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clients) => {
      for (const client of clients) {
        client.postMessage({ type: 'PUSH_SUBSCRIPTION_CHANGED' });
      }
    })
  );
});
