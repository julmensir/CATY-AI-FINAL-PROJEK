# ERD dan Skema Relasional Database PostgreSQL CATY

Dokumentasi ini menjelaskan relasi antar tabel secara lengkap sesuai dengan diagram ERD sistem CATY. Semua relasi dirancang agar **aplikasi tetap berjalan dengan normal**, stabil, dan performa tinggi.

---

## 1. Ringkasan Relasi Antar Tabel (Foreign Key Mapping)

Berikut adalah daftar relasi antar tabel (Foreign Key) yang menghubungkan seluruh tabel dalam database `db_caty`:

| Tabel Anak (Foreign Key) | Kolom Relasi | Tabel Induk (Primary Key) | Jenis Relasi | Keterangan On Delete |
|--------------------------|--------------|---------------------------|--------------|----------------------|
| **knowledge** | `id_admin` | `admin (id_admin)` | Many-to-One | `ON DELETE SET NULL` |
| **knowledge_chunks** | `id_knowledge` | `knowledge (id)` | Many-to-One | `ON DELETE CASCADE` |
| **memory** | `id_knowledge` | `knowledge (id)` | Many-to-One | `ON DELETE SET NULL` |
| **unanswered_questions** | `session_id` | `sessions (id)` | Many-to-One | `ON DELETE SET NULL` |
| **learning_queue** | `unanswered_id` | `unanswered_questions (id)` | Many-to-One | `ON DELETE SET NULL` |
| **messages** | `session_id` | `sessions (id)` | Many-to-One | `ON DELETE CASCADE` |
| **feedback** | `session_id` | `sessions (id)` | Many-to-One | `ON DELETE SET NULL` |
| **feedback** | `message_id` | `messages (id)` | Many-to-One | `ON DELETE SET NULL` |
| **analytics_events** | `session_id` | `sessions (id)` | Many-to-One | `ON DELETE SET NULL` |

---

## 2. Penjelasan Detail Setiap Relasi & Alur Data

### A. Hubungan `admin` ➔ `knowledge`
- **Tabel Induk**: `admin` (`id_admin`)
- **Tabel Anak**: `knowledge` (`id_admin`)
- **Penjelasan**: Setiap artikel atau dokumen pengetahuan dalam basis pengetahuan (`knowledge`) dapat dikelola atau ditambahkan oleh seorang admin (`admin`). Jika akun admin dihapus, data knowledge tetap aman (`SET NULL`).

### B. Hubungan `knowledge` ➔ `knowledge_chunks` & `memory`
- **Tabel Induk**: `knowledge` (`id`)
- **Tabel Anak**: `knowledge_chunks` (`id_knowledge`) & `memory` (`id_knowledge`)
- **Penjelasan**: 
  - Dokumen besar dipecah menjadi beberapa potongan (`knowledge_chunks`) untuk keperluan pencarian RAG (Retrieval-Augmented Generation). Hubungannya adalah *1-to-Many* dengan `ON DELETE CASCADE` (jika dokumen dihapus, potongan ikut terhapus).
  - Memori AI (`memory`) dapat merujuk ke dokumen sumber asli (`id_knowledge`) agar dapat dilacak asal-usul pengetahuannya.

### C. Hubungan `sessions` dengan Sesi Warga (`messages`, `feedback`, `analytics_events`, `unanswered_questions`)
- **Tabel Induk**: `sessions` (`id`)
- **Tabel Anak**: 
  - `messages` (`session_id`) — menyimpan riwayat chat (1 sesi punya banyak pesan).
  - `feedback` (`session_id`, `message_id`) — umpan balik warga terhadap jawaban bot.
  - `analytics_events` (`session_id`) — pencatatan event atau statistik harian per sesi.
  - `unanswered_questions` (`session_id`) — pertanyaan warga yang belum terjawab pada sesi tersebut.
- **Penjelasan**: Setiap interaksi warga berpusat pada satu sesi (`sessions`). Relasi ini memastikan seluruh aktivitas warga terstruktur rapi untuk keperluan analitik di Dashboard Admin.

### D. Hubungan `unanswered_questions` ➔ `learning_queue`
- **Tabel Induk**: `unanswered_questions` (`id`)
- **Tabel Anak**: `learning_queue` (`unanswered_id`)
- **Penjelasan**: Ketika warga menanyakan sesuatu yang tidak ada di buku pengetahuan, dicatat ke `unanswered_questions`, lalu dimasukkan ke dalam antrean pembelajaran (`learning_queue`) untuk diselesaikan oleh admin.

---

## 3. Kompatibilitas dan Keamanan Sistem (Backward Compatibility)

- **Aman untuk Aplikasi Berjalan**: Seluruh constraint relasi menggunakan `ON DELETE SET NULL` atau `ON DELETE CASCADE` sehingga operasi penghapusan data tidak akan melanggar aturan integritas referensial (foreign key violation).
- **Inisialisasi Otomatis**: Skema database di dalam file `db/schema.sql` dan `db/db_caty.sql` dijalankan otomatis oleh aplikasi saat server dimulai (`index.js`).
- **Indeks Kinerja**: Disediakan index pada kolom relasi (seperti `idx_messages_session`, `idx_chunks_knowledge`, dll) agar performa query tetap cepat meskipun data percakapan warga mencapai ribuan baris.

---
*(Dokumentasi ERD & Relasi ini sepenuhnya diselaraskan dengan skrip `db/schema.sql` dan ERD resmi proyek CATY).*
