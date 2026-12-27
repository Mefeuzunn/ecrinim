/**
 * KAPSAMLI ÇİFT UYGULAMASI ÖZELLİKLERİ YÖNETİCİSİ
 *
 * - Canlı Durum & Ruh Hali Paylaşımı (Bizim Alan + Hero Pill)
 * - Ortak Aşk Panosu / Günlük Notlar (Kalpleme, Silme, Push Bildirim)
 * - Özel Günler & Geri Sayım Hatırlatıcıları
 * - Senkronize Ortak Hayal Listesi (Bucket List)
 * - Ortak Galeri Fotoğraf Ekleme (İstemci Canvas Sıkıştırma + Sunucu Kayıt)
 * - Canlı Sevgi Sinyali Geçmişi (Okundu / İletildi Takibi)
 */

import { CONFIG } from './config.js?v=3.1';
import { cosmicAudio } from './audio.js';

export function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function formatRelativeTime(isoString) {
  if (!isoString) return 'Henüz güncellenmedi';
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) return '';
  const diffSec = Math.max(0, Math.floor((Date.now() - date.getTime()) / 1000));
  if (diffSec < 45) return 'Az önce';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin} dk önce`;
  const diffHour = Math.floor(diffMin / 60);
  if (diffHour < 24) return `${diffHour} sa önce`;
  const diffDay = Math.floor(diffHour / 24);
  if (diffDay < 7) return `${diffDay} gün önce`;
  return new Intl.DateTimeFormat('tr-TR', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }).format(date);
}

function compressImageToDataUrl(file, maxSize = 960, quality = 0.82) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Dosya okunamadı'));
    reader.onload = (ev) => {
      const img = new Image();
      img.onerror = () => reject(new Error('Görsel işlenemedi'));
      img.onload = () => {
        let { width, height } = img;
        if (width > maxSize || height > maxSize) {
          if (width >= height) {
            height = Math.round((height * maxSize) / width);
            width = maxSize;
          } else {
            width = Math.round((width * maxSize) / height);
            height = maxSize;
          }
        }
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, width, height);
        const dataUrl = canvas.toDataURL('image/jpeg', quality);
        resolve(dataUrl);
      };
      img.src = ev.target.result;
    };
    reader.readAsDataURL(file);
  });
}

export class CoupleFeaturesManager {
  constructor(app, syncClient) {
    this.app = app;
    this.sync = syncClient;

    this.selectedMood = { emoji: '🥰', label: 'Seni Düşünüyorum' };
    this.selectedNoteTheme = 'rose';
    this.pendingMemoryDataUrl = null;
    this.remoteMemories = [];
    this.localNotes = this.loadLocal('ecrinim_local_notes', [
      {
        id: 'local-1',
        author: 'Efe',
        title: 'Ortak Aşk Panomuza Hoş Geldin 💖',
        content: 'Buradan birbirimize günün her saati notlar bırakabilir, ruh halimizi paylaşabiliriz.',
        color_theme: 'rose',
        pinned: true,
        loved_by_partner: false,
        created_at: new Date().toISOString()
      }
    ]);
    this.localEvents = this.loadLocal('ecrinim_local_events', [
      { id: 'ev-1', title: '1. Yıl Dönümümüz', event_date: '2027-01-20', icon: '💍', created_by: 'Efe' },
      { id: 'ev-2', title: 'Sevgililer Günü', event_date: '2027-02-14', icon: '💘', created_by: 'Efe' }
    ]);
    this.localStatuses = this.loadLocal('ecrinim_local_statuses', {
      Efe: { role: 'Efe', mood_emoji: '🥰', mood_label: 'Seni Düşünüyorum', status_note: 'Kalbim her an seninle...', updated_at: new Date().toISOString() },
      Ecrin: { role: 'Ecrin', mood_emoji: '✨', mood_label: 'Yıldızların Altında', status_note: 'Bizim evrenimizdeyiz 💖', updated_at: new Date().toISOString() }
    });
  }

  loadLocal(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch (_) {
      return fallback;
    }
  }

  saveLocal(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch (_) {}
  }

  showFloatingBanner(msg) {
    let banner = document.getElementById('global-sync-toast');
    if (!banner) {
      banner = document.createElement('div');
      banner.id = 'global-sync-toast';
      banner.className = 'global-sync-toast';
      document.body.appendChild(banner);
    }
    banner.textContent = msg;
    banner.classList.add('show');
    clearTimeout(this._bannerTimer);
    this._bannerTimer = setTimeout(() => banner.classList.remove('show'), 3200);
  }

  init() {
    this.setupHeroStatusShortcut();
    this.setupMoodComposer();
    this.setupNotesComposer();
    this.setupEventsComposer();
    this.setupMemoryUploader();

    // İlk yerel çizim (sunucu gelmeden önce anında dolu görünür)
    this.renderStatuses(this.localStatuses);
    this.renderNotes(this.localNotes);
    this.renderEvents(this.localEvents);

    // Sunucu senkronizasyonlarını dinle
    this.sync.onSync((data) => this.handleSyncData(data));

    // Uzak anı fotoğraflarını çek
    this.refreshMemories();
  }

  handleSyncData(data) {
    if (!data) return;

    const spaceBadge = document.getElementById('space-sync-badge');
    const historyBadge = document.getElementById('love-history-sync-badge');

    if (data.dbConfigured) {
      if (spaceBadge) {
        spaceBadge.textContent = 'Bulut Senkronize';
        spaceBadge.classList.add('online');
      }
      if (historyBadge) {
        historyBadge.textContent = 'Canlı Senkronize';
        historyBadge.classList.add('online');
      }

      if (data.statuses) this.renderStatuses(data.statuses);
      if (Array.isArray(data.notes)) this.renderNotes(data.notes);
      if (Array.isArray(data.events)) this.renderEvents(data.events);
      if (Array.isArray(data.signals)) this.renderSignalHistory(data.signals);
      if (Array.isArray(data.dreams)) this.app.syncRemoteDreams(data.dreams);
      if (Array.isArray(data.wishes)) this.app.syncRemoteWishes(data.wishes);

      if (typeof data.memoriesCount === 'number' && data.memoriesCount !== this.remoteMemories.length) {
        this.refreshMemories();
      }
    } else {
      if (spaceBadge) {
        spaceBadge.textContent = 'Yerel Mod';
        spaceBadge.classList.remove('online');
      }
      if (historyBadge) {
        historyBadge.textContent = 'Yerel Mod';
        historyBadge.classList.remove('online');
      }
      this.renderStatuses(this.localStatuses);
    }

    const composerLabel = document.getElementById('mood-composer-label');
    if (composerLabel) {
      composerLabel.textContent = `${this.sync.role} olarak durumunu güncelle`;
    }
  }

  setupHeroStatusShortcut() {
    const pill = document.getElementById('hero-partner-status-pill');
    if (!pill) return;
    pill.addEventListener('click', (e) => {
      e.stopPropagation();
      this.app.triggerHaptic(12);
      const tabBtn = document.querySelector('.portal-tab-btn[data-tab="couple-space"]');
      if (tabBtn) tabBtn.click();
    });
  }

  // ==================== 1. CANLI DURUM & RUH HALİ ====================
  setupMoodComposer() {
    const chips = document.querySelectorAll('.mood-chip');
    const noteInput = document.getElementById('mood-note-input');
    const saveBtn = document.getElementById('save-mood-btn');
    const notifyToggle = document.getElementById('mood-notify-toggle');

    chips.forEach((chip) => {
      chip.addEventListener('click', () => {
        this.app.triggerHaptic(10);
        chips.forEach((c) => c.classList.remove('active'));
        chip.classList.add('active');
        this.selectedMood = {
          emoji: chip.dataset.emoji || '💖',
          label: chip.dataset.label || 'Seni Düşünüyorum'
        };
      });
    });

    if (saveBtn) {
      saveBtn.addEventListener('click', async () => {
        const statusNote = noteInput ? noteInput.value.trim() : '';
        const notifyPartner = notifyToggle ? notifyToggle.checked : true;
        saveBtn.disabled = true;
        const origText = saveBtn.textContent;
        saveBtn.textContent = 'Kaydediliyor...';

        this.app.triggerHaptic(18);
        cosmicAudio.playChime();

        if (this.sync.dbConfigured) {
          const res = await this.sync.postSyncAction({
            type: 'status',
            moodEmoji: this.selectedMood.emoji,
            moodLabel: this.selectedMood.label,
            statusNote,
            notifyPartner
          });
          if (res && res.ok) {
            const delivered = res.delivery && res.delivery.delivered > 0;
            this.showFloatingBanner(
              delivered
                ? `Durumun güncellendi ve ${this.sync.getPartnerRole()}'e bildirim gitti! ✨`
                : 'Durumun canlı olarak güncellendi! ✨'
            );
            if (noteInput) noteInput.value = '';
          } else {
            this.showFloatingBanner('Durum güncellenirken bir hata oluştu.');
          }
        } else {
          this.localStatuses[this.sync.role] = {
            role: this.sync.role,
            mood_emoji: this.selectedMood.emoji,
            mood_label: this.selectedMood.label,
            status_note: statusNote,
            updated_at: new Date().toISOString()
          };
          this.saveLocal('ecrinim_local_statuses', this.localStatuses);
          this.renderStatuses(this.localStatuses);
          if (noteInput) noteInput.value = '';
          this.showFloatingBanner('Durumun güncellendi! ✨');
        }

        saveBtn.disabled = false;
        saveBtn.textContent = origText;
      });
    }
  }

  renderStatuses(statuses) {
    if (!statuses) return;
    ['Efe', 'Ecrin'].forEach((role) => {
      const s = statuses[role];
      if (!s) return;
      const emojiEl = document.getElementById(`status-emoji-${role}`);
      const labelEl = document.getElementById(`status-label-${role}`);
      const noteEl = document.getElementById(`status-note-${role}`);
      const timeEl = document.getElementById(`status-time-${role}`);
      const cardEl = document.getElementById(`status-card-${role}`);

      if (emojiEl) emojiEl.textContent = s.mood_emoji || '💖';
      if (labelEl) labelEl.textContent = s.mood_label || 'Seni Düşünüyorum';
      if (noteEl) {
        noteEl.textContent = s.status_note || 'Şu an ekstra bir not yok';
        noteEl.classList.toggle('muted', !s.status_note);
      }
      if (timeEl) timeEl.textContent = formatRelativeTime(s.updated_at);
      if (cardEl) cardEl.classList.toggle('is-me', role === this.sync.role);
    });

    // Hero pill üzerinde sevgilinin anlık durumunu göster
    const partnerRole = this.sync.getPartnerRole();
    const partnerStatus = statuses[partnerRole];
    const heroText = document.getElementById('hero-partner-status-text');
    if (heroText && partnerStatus) {
      const rel = formatRelativeTime(partnerStatus.updated_at);
      heroText.textContent = `${partnerStatus.mood_emoji} ${partnerRole}: ${partnerStatus.mood_label} · ${rel}`;
    }
  }

  // ==================== 2. ORTAK AŞK PANOSU (NOTLAR) ====================
  setupNotesComposer() {
    const swatches = document.querySelectorAll('#note-color-picker .color-swatch');
    const form = document.getElementById('shared-note-form');
    const titleInput = document.getElementById('note-title-input');
    const contentInput = document.getElementById('note-content-input');
    const submitBtn = document.getElementById('submit-note-btn');

    swatches.forEach((btn) => {
      btn.addEventListener('click', () => {
        swatches.forEach((s) => s.classList.remove('active'));
        btn.classList.add('active');
        this.selectedNoteTheme = btn.dataset.theme || 'rose';
      });
    });

    if (form && contentInput) {
      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        const title = titleInput ? titleInput.value.trim() : '';
        const content = contentInput.value.trim();
        if (!content) return;

        if (submitBtn) {
          submitBtn.disabled = true;
          submitBtn.textContent = 'Gönderiliyor...';
        }
        this.app.triggerHaptic(18);
        cosmicAudio.playChime();

        if (this.sync.dbConfigured) {
          const res = await this.sync.postSyncAction({
            type: 'note-create',
            title,
            content,
            colorTheme: this.selectedNoteTheme
          });
          if (res && res.ok) {
            if (titleInput) titleInput.value = '';
            contentInput.value = '';
            this.app.triggerCosmicConfetti();
            const delivered = res.delivery && res.delivery.delivered > 0;
            this.showFloatingBanner(
              delivered
                ? `Notun panoya eklendi ve ${this.sync.getPartnerRole()}'e bildirim gitti! 💌`
                : 'Notun ortak panoya eklendi! 💌'
            );
          } else {
            this.showFloatingBanner('Not kaydedilemedi, tekrar dene.');
          }
        } else {
          const newNote = {
            id: 'local-' + Date.now(),
            author: this.sync.role,
            title,
            content,
            color_theme: this.selectedNoteTheme,
            pinned: false,
            loved_by_partner: false,
            created_at: new Date().toISOString()
          };
          this.localNotes.unshift(newNote);
          this.saveLocal('ecrinim_local_notes', this.localNotes);
          this.renderNotes(this.localNotes);
          if (titleInput) titleInput.value = '';
          contentInput.value = '';
          this.showFloatingBanner('Notun eklendi! 💌');
        }

        if (submitBtn) {
          submitBtn.disabled = false;
          submitBtn.textContent = 'Panoya Bırak 💌';
        }
      });
    }
  }

  renderNotes(notes) {
    const grid = document.getElementById('shared-notes-grid');
    const countPill = document.getElementById('notes-count-pill');
    if (countPill) countPill.textContent = `${notes.length} Not`;
    if (!grid) return;

    if (!notes.length) {
      grid.innerHTML = `<div class="love-history-empty">Ortak panomuzda henüz not yok. İlk notu sen bırak! 💌</div>`;
      return;
    }

    grid.innerHTML = notes.map((note) => {
      const avatar = note.author === 'Efe' ? '🧑🏻‍🚀' : '👸🏻';
      const theme = ['rose', 'gold', 'violet', 'nebula'].includes(note.color_theme) ? note.color_theme : 'rose';
      return `
        <article class="shared-note-card theme-${theme}" data-id="${escapeHtml(note.id)}">
          <div class="note-card-top">
            <span class="note-author-pill">${avatar} ${escapeHtml(note.author)}</span>
            <span class="note-time">${escapeHtml(formatRelativeTime(note.created_at))}</span>
          </div>
          ${note.title ? `<h4 class="note-card-title">${escapeHtml(note.title)}</h4>` : ''}
          <p class="note-card-content">${escapeHtml(note.content).replace(/\n/g, '<br>')}</p>
          <div class="note-card-actions">
            <button type="button" class="note-heart-btn ${note.loved_by_partner ? 'loved' : ''}" data-action="love" data-id="${escapeHtml(note.id)}">
              <span>${note.loved_by_partner ? '❤️ Kalplendi' : '🤍 Kalple'}</span>
            </button>
            <button type="button" class="note-delete-btn" data-action="delete" data-id="${escapeHtml(note.id)}" title="Notu Sil" aria-label="Notu Sil">🗑️</button>
          </div>
        </article>
      `;
    }).join('');

    grid.querySelectorAll('button[data-action]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const action = btn.dataset.action;
        const id = btn.dataset.id;
        this.app.triggerHaptic(12);

        if (action === 'love') {
          cosmicAudio.playSynthNote(659.25, 0.8);
          if (this.sync.dbConfigured) {
            await this.sync.postSyncAction({ type: 'note-love', id });
          } else {
            const target = this.localNotes.find((n) => String(n.id) === String(id));
            if (target) {
              target.loved_by_partner = !target.loved_by_partner;
              this.saveLocal('ecrinim_local_notes', this.localNotes);
              this.renderNotes(this.localNotes);
            }
          }
        } else if (action === 'delete') {
          if (!confirm('Bu notu panodan silmek istediğine emin misin?')) return;
          if (this.sync.dbConfigured) {
            await this.sync.postSyncAction({ type: 'note-delete', id });
          } else {
            this.localNotes = this.localNotes.filter((n) => String(n.id) !== String(id));
            this.saveLocal('ecrinim_local_notes', this.localNotes);
            this.renderNotes(this.localNotes);
          }
        }
      });
    });
  }

  // ==================== 3. ÖZEL GÜNLER & HATIRLATICI ====================
  setupEventsComposer() {
    const form = document.getElementById('shared-event-form');
    const iconSelect = document.getElementById('event-icon-select');
    const titleInput = document.getElementById('event-title-input');
    const dateInput = document.getElementById('event-date-input');

    if (form && titleInput && dateInput) {
      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        const title = titleInput.value.trim();
        const eventDate = dateInput.value;
        const icon = iconSelect ? iconSelect.value : '✨';
        if (!title || !eventDate) return;

        this.app.triggerHaptic(15);
        cosmicAudio.playChime();

        if (this.sync.dbConfigured) {
          const res = await this.sync.postSyncAction({
            type: 'event-create',
            title,
            eventDate,
            icon
          });
          if (res && res.ok) {
            titleInput.value = '';
            dateInput.value = '';
            this.showFloatingBanner(`"${title}" takvimimize eklendi! 🗓️`);
          }
        } else {
          this.localEvents.push({
            id: 'ev-' + Date.now(),
            title,
            event_date: eventDate,
            icon,
            created_by: this.sync.role
          });
          this.saveLocal('ecrinim_local_events', this.localEvents);
          this.renderEvents(this.localEvents);
          titleInput.value = '';
          dateInput.value = '';
          this.showFloatingBanner(`"${title}" eklendi! 🗓️`);
        }
      });
    }
  }

  renderEvents(events) {
    const grid = document.getElementById('shared-events-grid');
    if (!grid) return;

    if (!events.length) {
      grid.innerHTML = `<div class="love-history-empty">Henüz özel gün eklenmemiş. Aşağıdan ekleyebilirsin.</div>`;
      return;
    }

    const today = new Date();
    today.setHours(0, 0, 0, 0);

    grid.innerHTML = events.map((ev) => {
      const dateStr = String(ev.event_date || '').slice(0, 10);
      const [y, m, d] = dateStr.split('-').map(Number);
      const target = new Date(y, (m || 1) - 1, d || 1);
      const diffDays = Math.round((target - today) / (1000 * 60 * 60 * 24));

      let badgeText = '';
      let badgeClass = '';
      if (diffDays === 0) {
        badgeText = 'Bugün! 🎉';
        badgeClass = 'today';
      } else if (diffDays > 0) {
        badgeText = `${diffDays} Gün Kaldı`;
        badgeClass = 'upcoming';
      } else {
        badgeText = `${Math.abs(diffDays)} Gün Geçti`;
        badgeClass = 'passed';
      }

      const formattedDate = Number.isNaN(target.getTime())
        ? dateStr
        : new Intl.DateTimeFormat('tr-TR', { day: 'numeric', month: 'long', year: 'numeric' }).format(target);

      return `
        <div class="event-card">
          <div class="event-card-icon">${escapeHtml(ev.icon || '✨')}</div>
          <div class="event-card-body">
            <h4>${escapeHtml(ev.title)}</h4>
            <span class="event-card-date">${escapeHtml(formattedDate)}</span>
            <span class="event-days-pill ${badgeClass}">${escapeHtml(badgeText)}</span>
          </div>
          <div class="event-card-actions">
            <button type="button" class="event-remind-btn" data-action="remind" data-title="${escapeHtml(ev.title)}" data-days="${escapeHtml(badgeText)}" data-icon="${escapeHtml(ev.icon || '🗓️')}" title="Sevgiline Hatırlatma Bildirimi Gönder">
              🔔 Hatırlat
            </button>
            <button type="button" class="note-delete-btn" data-action="delete-event" data-id="${escapeHtml(ev.id)}" title="Sil" aria-label="Sil">✕</button>
          </div>
        </div>
      `;
    }).join('');

    grid.querySelectorAll('button[data-action]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const action = btn.dataset.action;
        this.app.triggerHaptic(14);

        if (action === 'remind') {
          if (!this.sync.dbConfigured) {
            this.showFloatingBanner('Hatırlatma bildirimi için bulut bağlantısı gerekli.');
            return;
          }
          btn.disabled = true;
          const res = await this.sync.postSyncAction({
            type: 'event-remind',
            title: btn.dataset.title,
            daysText: btn.dataset.days,
            icon: btn.dataset.icon
          });
          btn.disabled = false;
          if (res && res.ok) {
            this.showFloatingBanner(`${this.sync.getPartnerRole()}'in telefonuna hatırlatma gönderildi! 🔔`);
          }
        } else if (action === 'delete-event') {
          if (!confirm('Bu özel günü silmek istiyor musun?')) return;
          const id = btn.dataset.id;
          if (this.sync.dbConfigured) {
            await this.sync.postSyncAction({ type: 'event-delete', id });
          } else {
            this.localEvents = this.localEvents.filter((ev) => String(ev.id) !== String(id));
            this.saveLocal('ecrinim_local_events', this.localEvents);
            this.renderEvents(this.localEvents);
          }
        }
      });
    });
  }

  // ==================== 4. CANLI SEVGİ SİNYALİ GEÇMİŞİ ====================
  renderSignalHistory(signals) {
    const listEl = document.getElementById('love-history-list');
    if (!listEl) return;

    if (!signals || signals.length === 0) {
      listEl.innerHTML = `<div class="love-history-empty">Henüz kaydedilmiş sinyal yok. İlk sevgi sinyalini yukarıdaki kalpten gönder!</div>`;
      return;
    }

    listEl.innerHTML = signals.slice(0, 15).map((sig) => {
      const isMine = sig.sender === this.sync.role;
      const avatar = sig.sender === 'Efe' ? '🧑🏻‍🚀' : '👸🏻';
      let receipt = '✓ Kaydedildi';
      if (sig.replied_at) receipt = '💓 Karşılık Verildi';
      else if (sig.read_at) receipt = '✓✓ Görüldü';
      else if (sig.delivered_count > 0) receipt = '📡 Telefona Ulaştı';

      return `
        <div class="signal-feed-item ${isMine ? 'outgoing' : 'incoming'}">
          <div class="signal-feed-avatar">${avatar}</div>
          <div class="signal-feed-body">
            <div class="signal-feed-meta">
              <strong>${escapeHtml(sig.sender)} ➔ ${escapeHtml(sig.recipient)}</strong>
              <span>${escapeHtml(formatRelativeTime(sig.created_at))}</span>
            </div>
            <p class="signal-feed-text">"${escapeHtml(sig.message)}"</p>
            <span class="signal-feed-receipt">${receipt}</span>
          </div>
        </div>
      `;
    }).join('');
  }

  // ==================== 5. ORTAK GALERİ FOTOĞRAF YÜKLEME ====================
  setupMemoryUploader() {
    const toggleBtn = document.getElementById('toggle-memory-upload-btn');
    const form = document.getElementById('memory-upload-form');
    const cancelBtn = document.getElementById('cancel-memory-btn');
    const fileInput = document.getElementById('memory-file-input');
    const previewImg = document.getElementById('memory-preview-img');
    const placeholder = document.getElementById('memory-dropzone-placeholder');
    const titleInput = document.getElementById('memory-title-input');
    const subtitleInput = document.getElementById('memory-subtitle-input');
    const dateInput = document.getElementById('memory-date-input');
    const submitBtn = document.getElementById('submit-memory-btn');

    if (toggleBtn && form) {
      toggleBtn.addEventListener('click', () => {
        this.app.triggerHaptic(10);
        const visible = form.style.display !== 'none';
        form.style.display = visible ? 'none' : 'block';
      });
    }

    const resetForm = () => {
      this.pendingMemoryDataUrl = null;
      if (form) form.reset();
      if (previewImg) {
        previewImg.src = '';
        previewImg.style.display = 'none';
      }
      if (placeholder) placeholder.style.display = 'flex';
      if (form) form.style.display = 'none';
    };

    if (cancelBtn) {
      cancelBtn.addEventListener('click', resetForm);
    }

    if (fileInput) {
      fileInput.addEventListener('change', async () => {
        const file = fileInput.files && fileInput.files[0];
        if (!file) return;
        try {
          const compressed = await compressImageToDataUrl(file, 960, 0.82);
          this.pendingMemoryDataUrl = compressed;
          if (previewImg) {
            previewImg.src = compressed;
            previewImg.style.display = 'block';
          }
          if (placeholder) placeholder.style.display = 'none';
        } catch (err) {
          this.showFloatingBanner('Fotoğraf işlenemedi, başka bir görsel dene.');
        }
      });
    }

    if (form && submitBtn) {
      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        if (!this.pendingMemoryDataUrl) {
          this.showFloatingBanner('Önce telefonundan bir fotoğraf seçmelisin 📷');
          return;
        }
        const title = titleInput ? titleInput.value.trim() : '';
        const subtitle = subtitleInput ? subtitleInput.value.trim() : '';
        const takenDate = dateInput ? dateInput.value : '';
        if (!title) return;

        submitBtn.disabled = true;
        submitBtn.textContent = 'Yükleniyor...';
        this.app.triggerHaptic(20);

        if (this.sync.dbConfigured) {
          const res = await this.sync.uploadMemory({
            title,
            subtitle,
            takenDate,
            imageData: this.pendingMemoryDataUrl
          });
          if (res && res.ok && res.memory) {
            this.remoteMemories.unshift(res.memory);
            this.renderCombinedGallery();
            resetForm();
            this.app.triggerCosmicConfetti();
            cosmicAudio.playChime();
            this.showFloatingBanner(`Yeni anı galerimize eklendi ve ${this.sync.getPartnerRole()}'e bildirim gitti! 📸`);
          } else {
            this.showFloatingBanner((res && res.error) || 'Fotoğraf yüklenirken hata oluştu.');
          }
        } else {
          const localList = this.loadLocal('ecrinim_local_memories', []);
          localList.unshift({
            id: 'local-mem-' + Date.now(),
            title,
            subtitle,
            taken_date: takenDate,
            image_data: this.pendingMemoryDataUrl,
            created_by: this.sync.role
          });
          this.saveLocal('ecrinim_local_memories', localList.slice(0, 10));
          this.remoteMemories = localList;
          this.renderCombinedGallery();
          resetForm();
          this.showFloatingBanner('Anı yerel galeriye eklendi! 📸');
        }

        submitBtn.disabled = false;
        submitBtn.textContent = 'Anıyı Kaydet & Bildir ✨';
      });
    }
  }

  async refreshMemories() {
    if (this.sync.dbConfigured) {
      const list = await this.sync.fetchMemories();
      this.remoteMemories = list;
    } else {
      this.remoteMemories = this.loadLocal('ecrinim_local_memories', []);
    }
    this.renderCombinedGallery();
  }

  renderCombinedGallery() {
    const container = document.getElementById('gallery-grid');
    if (!container) return;

    const uploadedHtml = this.remoteMemories.map((mem) => {
      const cap = mem.subtitle ? `${mem.title} - ${mem.subtitle}` : mem.title;
      return `
        <div class="polaroid-card uploaded-memory-card" data-full="${escapeHtml(mem.image_data)}" data-caption="${escapeHtml(cap)}">
          <button type="button" class="memory-delete-badge" data-delete-memory="${escapeHtml(mem.id)}" title="Bu anıyı kaldır" aria-label="Anıyı Sil">✕</button>
          <span class="memory-author-tag">${mem.created_by === 'Efe' ? '🧑🏻‍🚀 Efe' : '👸🏻 Ecrin'}</span>
          <div class="polaroid-img-wrapper">
            <img src="${escapeHtml(mem.image_data)}" alt="${escapeHtml(mem.title)}" loading="lazy">
          </div>
          <div class="polaroid-caption">
            <h4>${escapeHtml(mem.title)}</h4>
            <p>${escapeHtml(mem.subtitle || mem.taken_date || 'Yeni Anımız ✨')}</p>
          </div>
        </div>
      `;
    }).join('');

    const staticHtml = CONFIG.gallery.map((item) => `
      <div class="polaroid-card" data-full="${escapeHtml(item.image)}" data-caption="${escapeHtml(item.title)} - ${escapeHtml(item.subtitle)}">
        <div class="polaroid-img-wrapper">
          <img src="${escapeHtml(item.image)}" alt="${escapeHtml(item.title)}" loading="lazy">
        </div>
        <div class="polaroid-caption">
          <h4>${escapeHtml(item.title)}</h4>
          <p>${escapeHtml(item.subtitle)}</p>
        </div>
      </div>
    `).join('');

    container.innerHTML = uploadedHtml + staticHtml;

    container.querySelectorAll('button[data-delete-memory]').forEach((btn) => {
      btn.addEventListener('click', async (e) => {
        e.stopPropagation();
        if (!confirm('Bu yüklenen anıyı galeriden silmek istiyor musun?')) return;
        const id = btn.dataset.deleteMemory;
        if (this.sync.dbConfigured) {
          await this.sync.deleteMemory(id);
          this.remoteMemories = this.remoteMemories.filter((m) => String(m.id) !== String(id));
        } else {
          this.remoteMemories = this.remoteMemories.filter((m) => String(m.id) !== String(id));
          this.saveLocal('ecrinim_local_memories', this.remoteMemories);
        }
        this.renderCombinedGallery();
      });
    });
  }
}
