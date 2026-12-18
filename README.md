# CATY - Chatbot AI Kemantren Tegalrejo

**Sistem Chatbot AI berbasis web untuk layanan informasi warga Kemantren Tegalrejo, Yogyakarta.**

---

## Deskripsi Singkat

CATY adalah asisten virtual yang membantu warga mendapatkan informasi mengenai layanan administrasi, persyaratan, jadwal kantor, dan topik lainnya berdasarkan **Buku Pengetahuan** yang telah disediakan. Sistem menggabungkan Hybrid RAG (BM25 + Embedding), Multi-Provider AI dengan mekanisme fallback, Knowledge Graph enricher, serta fitur dashboard admin dan laporan PDF.

---

## Fitur Utama

- **Hybrid RAG**: Pencarian knowledge base dengan kombinasi BM25 (keyword) dan vektor embedding untuk akurasi tinggi.
- **Multi-Provider AI (Fallback)**: Mendukung banyak provider AI (Gemini, OpenAI, Groq, Mistral, Cerebras, Together, Fireworks, xAI) dengan otomatik fallback ke provider cadang jika provider utama error atau tidak memiliki kunci API.
- **Knowledge Graph Enricher**: Membangun grafo pengetahuan dari buku menggunakan graphology, menyediakan relasi antar konsep (misal: hari libur → tutup, nikah → melibatkan).
- **Siklus Tertutup (Memori AI)**: Sistem memerhatikan pertanyaan yang belum terjawab, menyimpannya sebagai `unanswered_questions`, dan memungkinkan admin menambah jawaban untuk enrichment berkelanjutan.
- **Dashboard Admin**: Antarmuka terintegrated untuk melihat statistik (providers, knowledge chunks, memory, sessions), mengelola provider AI, dan mengekspor laporan PDF.
- **Laporan PDF**: Generate laporan penggunaan, feedback, dan statistik dalam format PDF menggunakan `jsPDF` dan plugin auto-table.

---

## Teknologi yang Digunakan

- **Runtime**: Node.js `>=20.0.0`
- **Framework**: Express.js
- **Database**: PostgreSQL (via `pg`)
- **Frontend**: HTML5, CSS3, JavaScript vanilla (Chart.js, vis-network, jsPDF, autotable)
- **Library Lain**:
  - `graphology` untuk manipulasi graf
  - `bcrypt` & `jsonwebtoken` untuk autentikasi
  - `dotenv` untuk konfigurasi environment
  - `helmet`, `cors`, `express-rate-limit` untuk keamanan
  - `@google/genai` untuk Gemini API
  - `vis-network` untuk visualisasi grafo
  - `compromise` untuk pemrosesan bahasa alami (optional)

---

## Prasyarat Instalasi

1. **Node.js** versi `>=20.0.0` terinstal.
2. **PostgreSQL** server berjalan, database `db_caty` dibuat.
3. **API Keys** untuk provider AI (misal: Gemini `GOOGLE_API_KEY`, OpenAI, Groq, dsb.) diperoleh dari masing-masing platform.
4. **ENCRYPTION_KEY** berupa string hex 64 karakter untuk enkripsi data sensitiv (disimpan di `.env`).

---

## Cara Menjalankan Aplikasi

1. **Clone/Unduh repositori** ini ke komputer lokal.
2. **Buka terminal** di folder proyek.
3. Jalankan instalasi dependensi:

   ```bash
   npm install
   ```

4. **Salin file contoh environment**:

   ```bash
   cp .env.example .env
   ```

5. **Edit file `.env`** sesuai petunjuk di bawah ini:

   ```env
   NODE_ENV=development
   USE_DB=true
   JWT_SECRET=ganti-dengan-string-32-huruf-acak
   ENCRYPTION_KEY=64-huruf-hex-acak
   PGHOST=localhost
   PGPORT=5432
   PGDATABASE=db_caty
   PGUSER=postgres
   PGPASSWORD=kata-sandi-postgres
   GOOGLE_API_KEY=ganti-dengan-key-gemini
   # API keys provider lain sesuai kebutuhan
   ```

6. **Mulai server**:

   ```bash
   npm start
   ```

   > **Catatan**: Skema tabel database PostgreSQL (`db/schema.sql`) akan dibuat/disinkronkan secara otomatis oleh aplikasi saat server pertama kali dijalankan.

7. Aplikasi akan tersedia di `http://localhost:3000` (atau port yang ditetapkan). Akses dashboard admin di `http://localhost:3000/admin`.

---

## Struktur Folder (Ringkas)

```
CATY/
├─ admin-public/          → Halaman & logika dashboard admin (HTML, JS, CSS)
├─ lib/                   → Modul utilitas Node.js
│   ├─ providers.js       → Logika pemanggil AI & fallback
│   ├─ rag-hybrid.js      → Hybrid RAG engine
│   ├─ rag-embedding.js   → Embedding engine wrapper
│   ├─ memory.js          → Manajemen memori sesi
│   ├─ db.js              → Inisialisasi pool PostgreSQL
│   ├─ provider-role.js   → Role-based provider access
│   ├─ classifier.js      → Klasifikasi pertanyaan warga
│   ├─ feedback.js        → Sistem feedback & learning
│   ├─ learning.js        → Queue pertanyaan belum terjawab
│   └─ summarizer.js      → Ringkasan harian & insight
├─ data/                  → File data statis & konfigurasi
│   ├─ knowledge/         → Buku pengetahuan (file .md)
│   ├─ knowledge-graph.json → Grafo pengetahuan
│   ├─ config.json        → Konfigurasi aplikasi (theme, contact, dsb.)
│   ├─ providers.json.enc → Daftar provider AI (terenkripsi)
│   ├─ keys.json.enc      → Kunci rahasia lainnya
│   └─ backups/           → Backup terenkripsi otomatis
├─ memory/                → File memori lokal (jika USE_DB=false)
│   └─ memory.md
├─ public/                → Aset publik (style.css, script.js, uploads)
├─ tmp/                   → Folder sementara backup/extract
├─ logs/                  → Log aplikasi
├─ docs/                  → Dokumentasi (ini)
├─ .env                   → Variabel environment (buat dari .env.example)
├─ package.json           → Dependensi & script Node
└─ index.js               → Titik masuk aplikasi Express
```