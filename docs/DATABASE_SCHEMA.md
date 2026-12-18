# Skema Database PostgreSQL untuk CATY

Berikut adalah tabel-tabel yang digunakan dalam database `db_caty` beserta penjelasan kolom-kolom utama.

| Tabel | Deskripsi | Kolom Utama |
|-------|-----------|-------------|
| **sessions** | Menyimpan sesi aktif setiap warga. | `id` (PK), `created_at` (timestamp), `last_activity` (timestamp), `message_count` (int) |
| **messages** | Riwayat pesan dalam setiap sesi. | `id` (PK), `session_id` (FK → sessions.id), `role` (enum: 'user'|'assistant'), `text` (text), `ts` (timestamp), `provider` (varchar), `model` (varchar), `source` (varchar) |
| **unanswered_questions** | Pertanyaan warga yang belum mendapat jawaban dari knowledge base, digunakan untuk pembelajaran berkelanjutan. | `id` (PK), `question` (text), `session_id` (FK → sessions.id), `count` (int), `first_asked` (timestamp), `last_asked` (timestamp), `resolved` (boolean), `resolved_at` (timestamp) |
| **providers** | Daftar provider AI yang terdaftar (bisa disimpan di file JSON.enc atau tabel DB). | `id` (PK), `name` (varchar), `api_key` (text, terenkripsi), `roles` (json), `models` (json), `enabled` (boolean), `created_at` (timestamp) |
| **notifications** | Notifikasi sistem (misal: backup sukses, kesalahan RAG). | `id` (PK), `type` (varchar), `title` (text), `message` (text), `level` (varchar), `timestamp` (timestamp), `is_read` (boolean) |
| **config** | Konfigurasi aplikasi umum (theme, contact, dll). | `key` (varchar PK), `value` (text), `updated_at` (timestamp) |

> **Catatan**:  
> - Jika `USE_DB=false`, beberapa data (seperti memory, providers) disimpan sebagai file terenkripsi di `data/` (seperti `providers.json.enc`, `memory.md`).  
> - Tabel `providers` dapat diasosiasikan dengan `lib/providers-db.js` saat `USE_DB=true`.  
> - Skema dapat diperluas sesuai kebutuhan fitur tambahan (misalnya tabel `feedback`, `learning_queue`, `analytics`).

---
