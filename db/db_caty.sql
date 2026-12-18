-- =====================================================
-- SKRIP DATABASE FINAL (CATY - KEMANTREN TEGALREJO)
-- 13 TABEL + RELASI (FOREIGN KEY) LENGKAP
-- =====================================================

-- 1. Tabel Admin
CREATE TABLE admin (
    id_admin SERIAL PRIMARY KEY,
    username TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    nama TEXT,
    created_at TIMESTAMPTZ DEFAULT NOW(),
    last_login TIMESTAMPTZ
);

-- 2. Tabel Config (Pengaturan Aplikasi)
CREATE TABLE config (
    "key" TEXT PRIMARY KEY,
    value JSONB NOT NULL,
    updated_at TIMESTAMPTZ DEFAULT NOW()
);

-- 3. Tabel Providers (Penyedia AI)
CREATE TABLE providers (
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

-- 4. Tabel Sessions (Sesi Chat Warga)
CREATE TABLE sessions (
    id TEXT PRIMARY KEY,
    created_at BIGINT NOT NULL,
    last_activity BIGINT NOT NULL,
    message_count INTEGER DEFAULT 0
);

-- 5. Tabel Knowledge (Basis Pengetahuan)
CREATE TABLE knowledge (
    id SERIAL PRIMARY KEY,
    id_admin INTEGER REFERENCES admin(id_admin) ON DELETE SET NULL,
    judul TEXT NOT NULL,
    kategori TEXT,
    isi TEXT NOT NULL,
    kata_kunci TEXT,
    source_file TEXT,
    created_at TIMESTAMPTZ DEFAULT NOW(),
    updated_at TIMESTAMPTZ DEFAULT NOW()
);

-- 6. Tabel Unanswered Questions (Pertanyaan Belum Terjawab)
CREATE TABLE unanswered_questions (
    id TEXT PRIMARY KEY,
    question TEXT NOT NULL,
    session_id TEXT REFERENCES sessions(id) ON DELETE SET NULL,
    count INTEGER DEFAULT 1,
    first_asked TIMESTAMPTZ NOT NULL,
    last_asked TIMESTAMPTZ NOT NULL,
    resolved BOOLEAN DEFAULT FALSE,
    resolved_at TIMESTAMPTZ
);

-- 7. Tabel Notifications (Notifikasi Admin)
CREATE TABLE notifications (
    id TEXT PRIMARY KEY,
    type TEXT,
    title TEXT NOT NULL,
    message TEXT,
    level TEXT DEFAULT 'warning',
    timestamp TIMESTAMPTZ NOT NULL,
    is_read BOOLEAN DEFAULT FALSE
);

-- 8. Tabel Messages (Pesan Obrolan)
CREATE TABLE messages (
    id SERIAL PRIMARY KEY,
    session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    role TEXT NOT NULL,
    text TEXT NOT NULL,
    ts BIGINT NOT NULL,
    provider TEXT,
    model TEXT,
    source TEXT
);

-- 9. Tabel Memory (Memori AI / Semantic Cache)
CREATE TABLE memory (
    id SERIAL PRIMARY KEY,
    timestamp TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    title TEXT,
    question TEXT NOT NULL,
    answer TEXT NOT NULL,
    variants TEXT[] DEFAULT ARRAY[]::TEXT[],
    keywords TEXT[] DEFAULT ARRAY[]::TEXT[],
    hit INTEGER DEFAULT 0,
    created_at TIMESTAMPTZ DEFAULT NOW(),
    id_knowledge INTEGER REFERENCES knowledge(id) ON DELETE SET NULL
);

-- 10. Tabel Learning Queue (Antrean Pembelajaran Admin)
CREATE TABLE learning_queue (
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

-- 11. Tabel Knowledge Chunks (Potongan Teks untuk RAG)
CREATE TABLE knowledge_chunks (
    id SERIAL PRIMARY KEY,
    source TEXT NOT NULL,
    chunk_index INTEGER NOT NULL,
    text TEXT NOT NULL,
    keywords TEXT,
    created_at TIMESTAMPTZ DEFAULT NOW(),
    id_knowledge INTEGER REFERENCES knowledge(id) ON DELETE CASCADE
);

-- 12. Tabel Feedback (Umpan Balik Warga)
CREATE TABLE feedback (
    id SERIAL PRIMARY KEY,
    question TEXT NOT NULL,
    answer TEXT NOT NULL,
    rating TEXT NOT NULL,
    session_id TEXT REFERENCES sessions(id) ON DELETE SET NULL,
    provider TEXT,
    model TEXT,
    source TEXT,
    timestamp TIMESTAMPTZ NOT NULL
);

-- 13. Tabel Analytics Events (Statistik Harian / Log)
CREATE TABLE analytics_events (
    id SERIAL PRIMARY KEY,
    event_type TEXT NOT NULL,
    session_id TEXT REFERENCES sessions(id) ON DELETE SET NULL,
    ts BIGINT NOT NULL,
    date_key TEXT NOT NULL
);

-- =====================================================
-- INDEX UNTUK OPTIMASI KECEPATAN APLIKASI
-- =====================================================
CREATE INDEX idx_messages_session ON messages(session_id);
CREATE INDEX idx_feedback_session ON feedback(session_id);
CREATE INDEX idx_feedback_rating ON feedback(rating);
CREATE INDEX idx_events_date ON analytics_events(date_key, event_type);
CREATE INDEX idx_lq_pending ON learning_queue(resolved, priority);
CREATE INDEX idx_unanswered_resolved ON unanswered_questions(resolved);
CREATE INDEX idx_knowledge_kategori ON knowledge(kategori);
CREATE INDEX idx_knowledge_admin ON knowledge(id_admin);