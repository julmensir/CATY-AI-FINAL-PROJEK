-- =====================================================
-- CATY - CHAT AI TEGALREJO YOGYAKARTA
-- ERD & Skema Relasional Database Lengkap (PostgreSQL)
-- Sesuai dengan Diagram ERD Proyek CATY
-- =====================================================

-- 1. TABEL ADMIN (Pengelola Sistem)
CREATE TABLE IF NOT EXISTS admin (
  id_admin SERIAL PRIMARY KEY,
  username TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  nama TEXT,
  last_login TIMESTAMPTZ,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

-- 2. TABEL CONFIG (Pengaturan Aplikasi)
CREATE TABLE IF NOT EXISTS config (
  "key" TEXT PRIMARY KEY,
  value JSONB NOT NULL,
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

-- 3. TABEL PROVIDERS (Penyedia AI & Model)
CREATE TABLE IF NOT EXISTS providers (
  id SERIAL PRIMARY KEY,
  name TEXT NOT NULL,
  display_name TEXT,
  api_key_enc TEXT NOT NULL,
  roles TEXT[] NOT NULL DEFAULT ARRAY['chat'],
  models TEXT[] DEFAULT ARRAY[]::TEXT[],
  embedding_models TEXT[] DEFAULT ARRAY[]::TEXT[],
  custom_endpoint TEXT,
  enabled BOOLEAN DEFAULT TRUE,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

-- 4. TABEL SESSIONS (Sesi Percakapan Warga)
CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  created_at BIGINT NOT NULL,
  last_activity BIGINT NOT NULL,
  message_count INTEGER DEFAULT 0
);

-- 5. TABEL KNOWLEDGE (Basis Pengetahuan / Dokumen Utama)
-- Berelasi dengan admin (1 admin dapat mengelola banyak knowledge)
CREATE TABLE IF NOT EXISTS knowledge (
  id BIGSERIAL PRIMARY KEY,
  id_admin INTEGER REFERENCES admin(id_admin) ON DELETE SET NULL,
  judul TEXT NOT NULL,
  kategori TEXT,
  isi TEXT NOT NULL,
  kata_kunci TEXT,
  source_file TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

-- 6. TABEL KNOWLEDGE_CHUNKS (Potongan Dokumen RAG)
-- Berelasi dengan knowledge (1 knowledge memiliki banyak chunks)
CREATE TABLE IF NOT EXISTS knowledge_chunks (
  id BIGSERIAL PRIMARY KEY,
  id_knowledge BIGINT REFERENCES knowledge(id) ON DELETE CASCADE,
  source TEXT NOT NULL,
  chunk_index INTEGER NOT NULL,
  text TEXT NOT NULL,
  keywords TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

-- 7. TABEL MEMORY (Memori AI / Semantic Cache)
-- Berelasi dengan knowledge (0 atau 1 knowledge referensi)
CREATE TABLE IF NOT EXISTS memory (
  id BIGSERIAL PRIMARY KEY,
  id_knowledge BIGINT REFERENCES knowledge(id) ON DELETE SET NULL,
  timestamp TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  title TEXT,
  question TEXT NOT NULL,
  answer TEXT NOT NULL,
  variants TEXT[] DEFAULT ARRAY[]::TEXT[],
  keywords TEXT[] DEFAULT ARRAY[]::TEXT[],
  hit INTEGER DEFAULT 0,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

-- 8. TABEL UNANSWERED_QUESTIONS (Pertanyaan Belum Terjawab)
-- Berelasi dengan sessions (1 sesi dapat memicu pertanyaan tak terjawab)
CREATE TABLE IF NOT EXISTS unanswered_questions (
  id TEXT PRIMARY KEY,
  session_id TEXT REFERENCES sessions(id) ON DELETE SET NULL,
  question TEXT NOT NULL,
  count INTEGER DEFAULT 1,
  first_asked TIMESTAMPTZ NOT NULL,
  last_asked TIMESTAMPTZ NOT NULL,
  resolved BOOLEAN DEFAULT FALSE,
  resolved_at TIMESTAMPTZ
);

-- 9. TABEL LEARNING_QUEUE (Antrean Pembelajaran Admin)
-- Berelasi dengan unanswered_questions
CREATE TABLE IF NOT EXISTS learning_queue (
  id TEXT PRIMARY KEY,
  unanswered_id TEXT REFERENCES unanswered_questions(id) ON DELETE SET NULL,
  question TEXT NOT NULL,
  original TEXT,
  variants TEXT[] DEFAULT ARRAY[]::TEXT[],
  count INTEGER DEFAULT 1,
  priority TEXT DEFAULT 'normal',
  first_asked TIMESTAMPTZ NOT NULL,
  last_asked TIMESTAMPTZ NOT NULL,
  resolved BOOLEAN DEFAULT FALSE
);

-- 10. TABEL MESSAGES (Pesan Chat Warga)
-- Berelasi dengan sessions (1 sesi memiliki banyak pesan)
CREATE TABLE IF NOT EXISTS messages (
  id BIGSERIAL PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  role TEXT NOT NULL,
  text TEXT NOT NULL,
  ts BIGINT NOT NULL,
  provider TEXT,
  model TEXT,
  source TEXT
);

-- 11. TABEL FEEDBACK (Umpan Balik / Rating Warga)
-- Berelasi dengan sessions dan messages
CREATE TABLE IF NOT EXISTS feedback (
  id BIGSERIAL PRIMARY KEY,
  session_id TEXT REFERENCES sessions(id) ON DELETE SET NULL,
  message_id BIGINT REFERENCES messages(id) ON DELETE SET NULL,
  question TEXT NOT NULL,
  answer TEXT NOT NULL,
  rating TEXT NOT NULL,
  provider TEXT,
  model TEXT,
  source TEXT,
  timestamp TIMESTAMPTZ NOT NULL
);

-- 12. TABEL ANALYTICS_EVENTS (Event Statistik Sistem)
-- Berelasi dengan sessions
CREATE TABLE IF NOT EXISTS analytics_events (
  id BIGSERIAL PRIMARY KEY,
  session_id TEXT REFERENCES sessions(id) ON DELETE SET NULL,
  event_type TEXT NOT NULL,
  ts BIGINT NOT NULL,
  date_key TEXT NOT NULL
);

-- 13. TABEL NOTIFICATIONS (Notifikasi Admin)
CREATE TABLE IF NOT EXISTS notifications (
  id TEXT PRIMARY KEY,
  type TEXT,
  title TEXT NOT NULL,
  message TEXT,
  level TEXT DEFAULT 'warning',
  timestamp TIMESTAMPTZ NOT NULL,
  is_read BOOLEAN DEFAULT FALSE
);

-- ========== INDEX KINERJA (PERFORMANCE INDEXES) ==========
CREATE INDEX IF NOT EXISTS idx_messages_session ON messages(session_id);
CREATE INDEX IF NOT EXISTS idx_feedback_session ON feedback(session_id);
CREATE INDEX IF NOT EXISTS idx_feedback_rating ON feedback(rating);
CREATE INDEX IF NOT EXISTS idx_events_date ON analytics_events(date_key, event_type);
CREATE INDEX IF NOT EXISTS idx_lq_pending ON learning_queue(resolved, priority);
CREATE INDEX IF NOT EXISTS idx_unanswered_resolved ON unanswered_questions(resolved);
CREATE INDEX IF NOT EXISTS idx_knowledge_kategori ON knowledge(kategori);
CREATE INDEX IF NOT EXISTS idx_knowledge_admin ON knowledge(id_admin);
CREATE INDEX IF NOT EXISTS idx_chunks_knowledge ON knowledge_chunks(id_knowledge);
CREATE INDEX IF NOT EXISTS idx_memory_knowledge ON memory(id_knowledge);
