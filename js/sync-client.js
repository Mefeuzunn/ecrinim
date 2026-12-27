/**
 * GERÇEK ZAMANLI SENKRONİZASYON & WEB PUSH YÖNETİCİSİ
 *
 * - Cihaz kimliği (device_id) ve rol (Efe / Ecrin) yönetimi
 * - Gerçek VAPID Web Push aboneliği (kilit ekranı ve kapalı uygulama desteği)
 * - Sunucu ile canlı senkronizasyon (/api/sync, /api/signals, /api/memories, /api/push)
 * - Veritabanı henüz bağlı değilse yerel (localStorage) zarif yedekleme
 */

function urlBase64ToUint8Array(base64String) {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = window.atob(base64);
  const outputArray = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; ++i) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

function getOrCreateDeviceId() {
  let id = localStorage.getItem('ecrinim_device_id');
  if (!id) {
    if (window.crypto && typeof window.crypto.randomUUID === 'function') {
      id = 'dev_' + window.crypto.randomUUID();
    } else {
      id = 'dev_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 10);
    }
    localStorage.setItem('ecrinim_device_id', id);
  }
  return id;
}

function detectPlatform() {
  const ua = navigator.userAgent || '';
  const isIOS = /iPad|iPhone|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const isAndroid = /Android/i.test(ua);
  const isStandalone = window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
  if (isIOS) return isStandalone ? 'ios-pwa' : 'ios-safari';
  if (isAndroid) return isStandalone ? 'android-pwa' : 'android-web';
  return isStandalone ? 'desktop-pwa' : 'desktop-web';
}

export class CoupleSyncClient {
  constructor() {
    this.deviceId = getOrCreateDeviceId();
    this.platform = detectPlatform();
    this.role = localStorage.getItem('ecrinim_device_role') || 'Efe';
    if (this.role !== 'Efe' && this.role !== 'Ecrin') {
      this.role = 'Efe';
    }

    this.dbConfigured = false;
    this.pushConfigured = false;
    this.vapidPublicKey = null;
    this.swRegistration = null;
    this.pushSubscribed = false;
    this.lastSyncData = null;
    this.pollTimer = null;
    this.listeners = new Set();
    this.pushListeners = new Set();
    this.knownSignalIds = new Set();
    this.initialSyncDone = false;
  }

  getPartnerRole() {
    return this.role === 'Efe' ? 'Ecrin' : 'Efe';
  }

  isIOSBrowserNotInstalled() {
    return this.platform === 'ios-safari';
  }

  onSync(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  onIncomingPush(fn) {
    this.pushListeners.add(fn);
    return () => this.pushListeners.delete(fn);
  }

  emitSync(data) {
    this.lastSyncData = data;
    for (const fn of this.listeners) {
      try {
        fn(data);
      } catch (e) {
        console.warn('Sync listener error:', e);
      }
    }
  }

  emitIncomingPush(payload) {
    for (const fn of this.pushListeners) {
      try {
        fn(payload);
      } catch (e) {
        console.warn('Push listener error:', e);
      }
    }
  }

  async init() {
    if ('serviceWorker' in navigator) {
      try {
        this.swRegistration = await navigator.serviceWorker.register('/sw.js');
        navigator.serviceWorker.addEventListener('message', (event) => {
          const msg = event.data || {};
          if (msg.type === 'PUSH_RECEIVED' && msg.payload) {
            this.emitIncomingPush(msg.payload);
            this.syncNow();
          } else if (msg.type === 'PUSH_SUBSCRIPTION_CHANGED') {
            this.syncExistingPushSubscription();
          } else if (msg.type === 'NAVIGATE_HASH' && msg.url) {
            const hash = msg.url.includes('#') ? '#' + msg.url.split('#')[1] : '';
            if (hash) {
              window.location.hash = hash;
              window.dispatchEvent(new HashChangeEvent('hashchange'));
            }
          }
        });
      } catch (err) {
        console.warn('SW registration failed:', err);
      }
    }

    await this.syncNow();
    await this.syncExistingPushSubscription();
    this.startPolling();

    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) {
        this.syncNow();
      }
    });
    window.addEventListener('online', () => this.syncNow());
  }

  startPolling() {
    if (this.pollTimer) clearInterval(this.pollTimer);
    this.pollTimer = setInterval(() => {
      if (!document.hidden) {
        this.syncNow();
      }
    }, 8000);
  }

  async setRole(newRole) {
    if (newRole !== 'Efe' && newRole !== 'Ecrin') return;
    this.role = newRole;
    localStorage.setItem('ecrinim_device_role', newRole);

    if (this.dbConfigured) {
      try {
        await fetch('/api/push', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'switch-role',
            deviceId: this.deviceId,
            role: newRole
          })
        });
      } catch (_) {}
      await this.syncExistingPushSubscription();
    }
    await this.syncNow();
  }

  async syncNow() {
    try {
      const qs = new URLSearchParams({
        role: this.role,
        deviceId: this.deviceId
      });
      const res = await fetch(`/api/sync?${qs.toString()}`, { cache: 'no-store' });
      if (!res.ok) return null;
      const data = await res.json();

      this.dbConfigured = Boolean(data.dbConfigured);
      this.pushConfigured = Boolean(data.pushConfigured);
      if (data.vapidPublicKey) {
        this.vapidPublicKey = data.vapidPublicKey;
      }

      // İlk senkronizasyondan sonra yeni gelen okunmamış sevgi sinyallerini yakala
      if (data.dbConfigured && Array.isArray(data.signals)) {
        if (!this.initialSyncDone) {
          for (const sig of data.signals) {
            this.knownSignalIds.add(sig.id);
          }
          this.initialSyncDone = true;
        } else {
          for (const sig of data.signals) {
            if (!this.knownSignalIds.has(sig.id)) {
              this.knownSignalIds.add(sig.id);
              if (sig.recipient === this.role && sig.sender !== this.role) {
                this.emitIncomingPush({
                  type: 'love',
                  sender: sig.sender,
                  recipient: sig.recipient,
                  body: sig.message,
                  signalId: sig.id
                });
              }
            }
          }
        }
      }

      this.emitSync(data);
      return data;
    } catch (err) {
      return null;
    }
  }

  async getServiceWorkerReady() {
    if (!('serviceWorker' in navigator)) return null;
    if (this.swRegistration) {
      try {
        return await navigator.serviceWorker.ready;
      } catch (_) {
        return this.swRegistration;
      }
    }
    try {
      return await navigator.serviceWorker.ready;
    } catch (_) {
      return null;
    }
  }

  async syncExistingPushSubscription() {
    if (!('PushManager' in window) || !('Notification' in window)) {
      this.pushSubscribed = false;
      return false;
    }
    if (Notification.permission !== 'granted') {
      this.pushSubscribed = false;
      return false;
    }

    const reg = await this.getServiceWorkerReady();
    if (!reg || !reg.pushManager) return false;

    try {
      let sub = await reg.pushManager.getSubscription();
      if (!sub && this.vapidPublicKey) {
        sub = await reg.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: urlBase64ToUint8Array(this.vapidPublicKey)
        });
      }

      if (sub) {
        this.pushSubscribed = true;
        if (this.dbConfigured) {
          await fetch('/api/push', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              action: 'subscribe',
              deviceId: this.deviceId,
              role: this.role,
              platform: this.platform,
              subscription: sub.toJSON()
            })
          });
        }
        return true;
      }
    } catch (err) {
      console.warn('Existing push subscription sync warning:', err);
    }
    return false;
  }

  async enablePushNotifications() {
    if (this.isIOSBrowserNotInstalled()) {
      return {
        ok: false,
        code: 'IOS_PWA_REQUIRED',
        message: "iPhone'da kilit ekranı bildirimi için önce Safari'den Paylaş ➔ Ana Ekrana Ekle diyerek uygulamayı açmalısın."
      };
    }

    if (!('Notification' in window)) {
      return {
        ok: false,
        code: 'NOT_SUPPORTED',
        message: 'Bu tarayıcı bildirimleri desteklemiyor.'
      };
    }

    const permission = await Notification.requestPermission();
    if (permission !== 'granted') {
      return {
        ok: false,
        code: 'PERMISSION_DENIED',
        message: 'Bildirim izni verilmedi. Telefon veya tarayıcı ayarlarından izin verebilirsin.'
      };
    }

    const reg = await this.getServiceWorkerReady();
    if (!reg || !reg.pushManager) {
      return {
        ok: true,
        mode: 'local-only',
        message: 'Tarayıcı bildirimleri açıldı (arka plan PushManager desteklenmiyor).'
      };
    }

    if (!this.vapidPublicKey) {
      await this.syncNow();
    }

    if (!this.vapidPublicKey || !this.dbConfigured) {
      return {
        ok: true,
        mode: 'permission-only',
        message: 'Cihaz izni verildi! Sunucu VAPID + Veritabanı bağlandığında kilit ekranı push otomatik aktifleşecek.'
      };
    }

    try {
      let sub = await reg.pushManager.getSubscription();
      if (!sub) {
        sub = await reg.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: urlBase64ToUint8Array(this.vapidPublicKey)
        });
      }

      const res = await fetch('/api/push', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'subscribe',
          deviceId: this.deviceId,
          role: this.role,
          platform: this.platform,
          subscription: sub.toJSON()
        })
      });
      const json = await res.json();
      if (!res.ok || !json.ok) {
        return { ok: false, message: json.error || 'Push aboneliği kaydedilemedi.' };
      }

      this.pushSubscribed = true;
      await this.syncNow();
      return {
        ok: true,
        mode: 'web-push',
        message: 'Gerçek kilit ekranı bildirimleri aktif! Uygulama kapalıyken bile bildirim alacaksın.'
      };
    } catch (err) {
      console.error('Push subscribe error:', err);
      return {
        ok: false,
        message: 'Push aboneliği başlatılırken hata oluştu: ' + (err.message || err)
      };
    }
  }

  async sendServerPushTest() {
    if (this.dbConfigured && this.pushConfigured && this.pushSubscribed) {
      const res = await fetch('/api/push', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'test',
          deviceId: this.deviceId,
          role: this.role
        })
      });
      const json = await res.json();
      if (res.ok && json.ok && json.delivery && json.delivery.delivered > 0) {
        return { ok: true, mode: 'real-web-push', delivery: json.delivery };
      }
    }

    // Yedek: Yerel Service Worker bildirimi
    const reg = await this.getServiceWorkerReady();
    const title = '❤️ Seni Seviyorum! (Test Bildirimi)';
    const body = `${this.getPartnerRole()}'den gelen sevgi sinyalleri kilit ekranına bu şekilde düşecek ✨`;

    if (reg && reg.showNotification) {
      await reg.showNotification(title, {
        body,
        icon: '/apple-touch-icon.png',
        badge: '/assets/icons/favicon-32x32.png',
        vibrate: [180, 80, 220, 90, 280],
        tag: `ecrinim-local-test-${Date.now()}`,
        renotify: true,
        data: { url: '/#love' }
      });
      return { ok: true, mode: 'local-sw' };
    }

    if ('Notification' in window && Notification.permission === 'granted') {
      new Notification(title, { body, icon: '/apple-touch-icon.png' });
      return { ok: true, mode: 'local-browser' };
    }

    return { ok: false, message: 'Önce bildirim iznini açmalısın.' };
  }

  async sendLoveSignal(message, signalType = 'love') {
    if (!this.dbConfigured) {
      return { ok: false, fallback: true };
    }
    const res = await fetch('/api/signals', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        sender: this.role,
        message,
        signalType
      })
    });
    const json = await res.json();
    if (res.ok && json.ok) {
      if (json.signal && json.signal.id) {
        this.knownSignalIds.add(json.signal.id);
      }
      this.syncNow();
    }
    return json;
  }

  async markSignalsRead() {
    if (!this.dbConfigured) return;
    try {
      await fetch('/api/signals', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'mark-read', role: this.role })
      });
    } catch (_) {}
  }

  async postSyncAction(payload) {
    if (!this.dbConfigured) {
      return { ok: false, fallback: true };
    }
    const res = await fetch('/api/sync', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ role: this.role, ...payload })
    });
    const json = await res.json();
    if (res.ok && json.ok) {
      this.syncNow();
    }
    return json;
  }

  async fetchMemories() {
    try {
      const res = await fetch('/api/memories', { cache: 'no-store' });
      if (!res.ok) return [];
      const json = await res.json();
      return Array.isArray(json.memories) ? json.memories : [];
    } catch (_) {
      return [];
    }
  }

  async uploadMemory({ title, subtitle, takenDate, imageData }) {
    const res = await fetch('/api/memories', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        role: this.role,
        title,
        subtitle,
        takenDate,
        imageData
      })
    });
    return res.json();
  }

  async deleteMemory(id) {
    const res = await fetch('/api/memories', {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id })
    });
    return res.json();
  }
}

export const syncClient = new CoupleSyncClient();
