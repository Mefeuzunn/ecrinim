const { neon } = require('@neondatabase/serverless');

let cachedSql = null;
let schemaReadyPromise = null;

function getDatabaseUrl() {
  return process.env.DATABASE_URL || process.env.POSTGRES_URL || '';
}

function isDbConfigured() {
  return Boolean(getDatabaseUrl());
}

function getSql() {
  const url = getDatabaseUrl();
  if (!url) {
    throw new Error('DATABASE_URL is not configured');
  }
  if (!cachedSql) {
    cachedSql = neon(url);
  }
  return cachedSql;
}

const DEFAULT_DREAMS = [
  { text: 'Kuzey ışıklarının altında el ele gökyüzünü izlemek', done: false },
  { text: 'Yağmurun altında sırılsıklam olana kadar dans etmek', done: false },
  { text: 'Kendi evimizin balkonunda sıcak kahvelerimizle gün batımını seyretmek', done: false },
  { text: 'Hiç bilmediğimiz bir sahil kasabasında kaybolmak', done: false },
  { text: 'Birlikte bir fidan dikip onunla beraber büyümek', done: false },
  { text: 'Yıldızların altında çadır kurup sabaha kadar konuşmak', done: true },
  { text: 'Birlikte kocaman bir kitaplık dolusu anı biriktirmek', done: false },
  { text: 'Saçlarımız beyazlayana kadar el ele yürümek', done: false }
];

const DEFAULT_EVENTS = [
  { title: '1. Yıl Dönümümüz', event_date: '2027-01-20', icon: '💍', created_by: 'Efe' },
  { title: 'Sevgililer Günü', event_date: '2027-02-14', icon: '💘', created_by: 'Efe' }
];

const DEFAULT_WISHES = [
  { text: 'Sonsuza kadar seninle olmak ✨', author: 'Efe' },
  { text: 'Gözlerinin hiç solmaması 🌸', author: 'Efe' }
];

async function initSchemaInternal() {
  const sql = getSql();

  await sql`
    CREATE TABLE IF NOT EXISTS push_subscriptions (
      id SERIAL PRIMARY KEY,
      device_id TEXT UNIQUE NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('Efe', 'Ecrin')),
      endpoint TEXT NOT NULL,
      p256dh TEXT NOT NULL,
      auth TEXT NOT NULL,
      user_agent TEXT DEFAULT '',
      platform TEXT DEFAULT 'web',
      active BOOLEAN DEFAULT TRUE,
      last_seen_at TIMESTAMPTZ DEFAULT NOW(),
      created_at TIMESTAMPTZ DEFAULT NOW(),
      updated_at TIMESTAMPTZ DEFAULT NOW()
    )
  `;

  await sql`
    CREATE INDEX IF NOT EXISTS idx_push_subscriptions_role_active
    ON push_subscriptions (role, active)
  `;

  await sql`
    CREATE TABLE IF NOT EXISTS love_signals (
      id SERIAL PRIMARY KEY,
      sender TEXT NOT NULL CHECK (sender IN ('Efe', 'Ecrin')),
      recipient TEXT NOT NULL CHECK (recipient IN ('Efe', 'Ecrin')),
      message TEXT NOT NULL,
      signal_type TEXT DEFAULT 'love',
      delivered_count INTEGER DEFAULT 0,
      read_at TIMESTAMPTZ,
      replied_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ DEFAULT NOW()
    )
  `;

  await sql`
    CREATE INDEX IF NOT EXISTS idx_love_signals_created
    ON love_signals (created_at DESC)
  `;

  await sql`
    CREATE TABLE IF NOT EXISTS partner_status (
      role TEXT PRIMARY KEY CHECK (role IN ('Efe', 'Ecrin')),
      mood_emoji TEXT NOT NULL DEFAULT '💖',
      mood_label TEXT NOT NULL DEFAULT 'Seni Düşünüyorum',
      status_note TEXT DEFAULT '',
      updated_at TIMESTAMPTZ DEFAULT NOW()
    )
  `;

  await sql`
    CREATE TABLE IF NOT EXISTS shared_notes (
      id SERIAL PRIMARY KEY,
      author TEXT NOT NULL CHECK (author IN ('Efe', 'Ecrin')),
      title TEXT DEFAULT '',
      content TEXT NOT NULL,
      color_theme TEXT DEFAULT 'rose',
      pinned BOOLEAN DEFAULT FALSE,
      loved_by_partner BOOLEAN DEFAULT FALSE,
      created_at TIMESTAMPTZ DEFAULT NOW()
    )
  `;

  await sql`
    CREATE TABLE IF NOT EXISTS shared_dreams (
      id SERIAL PRIMARY KEY,
      text TEXT NOT NULL,
      done BOOLEAN DEFAULT FALSE,
      created_by TEXT NOT NULL DEFAULT 'Efe',
      completed_by TEXT,
      completed_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ DEFAULT NOW()
    )
  `;

  await sql`
    CREATE TABLE IF NOT EXISTS shared_memories (
      id SERIAL PRIMARY KEY,
      title TEXT NOT NULL,
      subtitle TEXT DEFAULT '',
      image_data TEXT NOT NULL,
      taken_date TEXT DEFAULT '',
      created_by TEXT NOT NULL CHECK (created_by IN ('Efe', 'Ecrin')),
      created_at TIMESTAMPTZ DEFAULT NOW()
    )
  `;

  await sql`
    CREATE TABLE IF NOT EXISTS shared_events (
      id SERIAL PRIMARY KEY,
      title TEXT NOT NULL,
      event_date DATE NOT NULL,
      icon TEXT DEFAULT '✨',
      created_by TEXT NOT NULL DEFAULT 'Efe',
      created_at TIMESTAMPTZ DEFAULT NOW()
    )
  `;

  await sql`
    CREATE TABLE IF NOT EXISTS shared_wishes (
      id SERIAL PRIMARY KEY,
      text TEXT NOT NULL,
      author TEXT NOT NULL DEFAULT 'Efe',
      created_at TIMESTAMPTZ DEFAULT NOW()
    )
  `;

  // Seed default partner statuses if missing
  await sql`
    INSERT INTO partner_status (role, mood_emoji, mood_label, status_note)
    VALUES
      ('Efe', '🥰', 'Seni Düşünüyorum', 'Kalbim her an seninle...'),
      ('Ecrin', '✨', 'Yıldızların Altında', 'Bizim evrenimizdeyiz 💖')
    ON CONFLICT (role) DO NOTHING
  `;

  // Seed default dreams once if table is empty
  const dreamCount = await sql`SELECT COUNT(*)::int AS count FROM shared_dreams`;
  if (dreamCount[0] && dreamCount[0].count === 0) {
    for (const d of DEFAULT_DREAMS) {
      await sql`
        INSERT INTO shared_dreams (text, done, created_by)
        VALUES (${d.text}, ${d.done}, 'Efe')
      `;
    }
  }

  // Seed default events once if table is empty
  const eventCount = await sql`SELECT COUNT(*)::int AS count FROM shared_events`;
  if (eventCount[0] && eventCount[0].count === 0) {
    for (const ev of DEFAULT_EVENTS) {
      await sql`
        INSERT INTO shared_events (title, event_date, icon, created_by)
        VALUES (${ev.title}, ${ev.event_date}, ${ev.icon}, ${ev.created_by})
      `;
    }
  }

  // Seed default wishes once if table is empty
  const wishCount = await sql`SELECT COUNT(*)::int AS count FROM shared_wishes`;
  if (wishCount[0] && wishCount[0].count === 0) {
    for (const w of DEFAULT_WISHES) {
      await sql`
        INSERT INTO shared_wishes (text, author)
        VALUES (${w.text}, ${w.author})
      `;
    }
  }

  // Seed welcome note once if table is empty
  const noteCount = await sql`SELECT COUNT(*)::int AS count FROM shared_notes`;
  if (noteCount[0] && noteCount[0].count === 0) {
    await sql`
      INSERT INTO shared_notes (author, title, content, color_theme, pinned)
      VALUES (
        'Efe',
        'Ortak Aşk Panomuza Hoş Geldin 💖',
        'Artık buradan birbirimize günün her saati notlar bırakabilir, ruh halimizi paylaşabilir ve kilit ekranımıza gerçek bildirimler gönderebiliriz sevgilim.',
        'rose',
        TRUE
      )
    `;
  }
}

async function ensureSchema() {
  if (!isDbConfigured()) return false;
  if (!schemaReadyPromise) {
    schemaReadyPromise = initSchemaInternal().catch((err) => {
      schemaReadyPromise = null;
      throw err;
    });
  }
  await schemaReadyPromise;
  return true;
}

module.exports = {
  isDbConfigured,
  getSql,
  ensureSchema
};
