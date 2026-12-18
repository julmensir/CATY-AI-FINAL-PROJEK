-- =====================================================
-- CATY - CHAT AI TEGALREJO YOGYAKARTA
-- Skema Database Final (1 Database - Tanpa Tabel Survei)
-- Database: db_caty - PostgreSQL
-- =====================================================

-- ========== DATABASE LAMA (DIPERTAHANKAN) ==========

CREATE TABLE IF NOT EXISTS config (
  "key" TEXT PRIMARY KEY,
  value JSONB NOT NULL,
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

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

CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  created_at BIGINT NOT NULL,
  last_activity BIGINT NOT NULL,
  message_count INTEGER DEFAULT 0
);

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

CREATE TABLE IF NOT EXISTS memory (
  id BIGSERIAL PRIMARY KEY,
  timestamp TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  title TEXT,
  question TEXT NOT NULL,
  answer TEXT NOT NULL,
  variants TEXT[] DEFAULT ARRAY[]::TEXT[],
  keywords TEXT[] DEFAULT ARRAY[]::TEXT[],
  hit INTEGER DEFAULT 0,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS unanswered_questions (
  id TEXT PRIMARY KEY,
  question TEXT NOT NULL,
  session_id TEXT REFERENCES sessions(id) ON DELETE SET NULL,
  count INTEGER DEFAULT 1,
  first_asked TIMESTAMPTZ NOT NULL,
  last_asked TIMESTAMPTZ NOT NULL,
  resolved BOOLEAN DEFAULT FALSE,
  resolved_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS learning_queue (
  id TEXT PRIMARY KEY,
  question TEXT NOT NULL,
  original TEXT,
  variants TEXT[] DEFAULT ARRAY[]::TEXT[],
  count INTEGER DEFAULT 1,
  priority TEXT DEFAULT 'normal',
  first_asked TIMESTAMPTZ NOT NULL,
  last_asked TIMESTAMPTZ NOT NULL,
  resolved BOOLEAN DEFAULT FALSE,
  unanswered_id TEXT REFERENCES unanswered_questions(id) ON DELETE SET NULL
);

CREATE TABLE IF NOT EXISTS feedback (
  id BIGSERIAL PRIMARY KEY,
  question TEXT NOT NULL,
  answer TEXT NOT NULL,
  rating TEXT NOT NULL,
  session_id TEXT REFERENCES sessions(id) ON DELETE SET NULL,
  message_id BIGINT REFERENCES messages(id) ON DELETE SET NULL,
  provider TEXT,
  model TEXT,
  source TEXT,
  timestamp TIMESTAMPTZ NOT NULL
);

CREATE TABLE IF NOT EXISTS analytics_events (
  id BIGSERIAL PRIMARY KEY,
  event_type TEXT NOT NULL,
  session_id TEXT REFERENCES sessions(id) ON DELETE SET NULL,
  ts BIGINT NOT NULL,
  date_key TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS knowledge_chunks (
  id BIGSERIAL PRIMARY KEY,
  source TEXT NOT NULL,
  chunk_index INTEGER NOT NULL,
  text TEXT NOT NULL,
  keywords TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS notifications (
  id TEXT PRIMARY KEY,
  type TEXT,
  title TEXT NOT NULL,
  message TEXT,
  level TEXT DEFAULT 'warning',
  timestamp TIMESTAMPTZ NOT NULL,
  is_read BOOLEAN DEFAULT FALSE -- Menggunakan is_read agar tidak bentrok
);

-- ========== DATABASE BARU (TAMBAHAN) ==========

CREATE TABLE IF NOT EXISTS admin (
  id_admin SERIAL PRIMARY KEY,
  username TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  nama TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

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

-- Hubungkan memory ke knowledge
ALTER TABLE memory ADD COLUMN IF NOT EXISTS id_knowledge BIGINT REFERENCES knowledge(id) ON DELETE SET NULL;

-- Hubungkan knowledge_chunks ke knowledge
ALTER TABLE knowledge_chunks ADD COLUMN IF NOT EXISTS id_knowledge BIGINT REFERENCES knowledge(id) ON DELETE CASCADE;

-- ========== INDEX BIAR CEPAT ==========
CREATE INDEX IF NOT EXISTS idx_messages_session ON messages(session_id);
CREATE INDEX IF NOT EXISTS idx_feedback_session ON feedback(session_id);
CREATE INDEX IF NOT EXISTS idx_feedback_rating ON feedback(rating);
CREATE INDEX IF NOT EXISTS idx_events_date ON analytics_events(date_key, event_type);
CREATE INDEX IF NOT EXISTS idx_lq_pending ON learning_queue(resolved, priority);
CREATE INDEX IF NOT EXISTS idx_unanswered_resolved ON unanswered_questions(resolved);
CREATE INDEX IF NOT EXISTS idx_knowledge_kategori ON knowledge(kategori);
CREATE INDEX IF NOT EXISTS idx_knowledge_admin ON knowledge(id_admin);