# Panduan Penambahan / Pengganti Provider AI di CATY

CATY mendukung Multiple Provider AI (Gemini, OpenAI, Groq, Mistral, Cerebras, Together, Fireworks, xAI) dengan mekanisme **fallback otomatis**. Bagian ini menjelaskan cara menambah atau mengganti provider melalui Admin Panel serta cara kerja sistem fallback.

## 1. Menambahkan Provider Baru

### Melalui Admin Panel

1. Buka halaman **Admin Dashboard** (`/admin`).
2. Pergi ke menu **“Provider AI”** atau **“Settings → Providers”**.
3. Klik tombol **“Add Provider”**.
4. Isi formulir:
   - **Nama Provider** (misal: `Gemini`, `Mistral`, `Groq`).
   - **Nama API Key** (nama variabel env, misal: `GOOGLE_API_KEY`, `MISTRAL_API_KEY`).
   - **Secret/API Key** (masukan kunci rahasia; disimpan terenkripsi jika `USE_DB=true`).
   - **Roles** (pilih role seperti `chat`, `embedding`). Default umumnya `chat`.
   - **Models** (daftar model yang tersedia, misal: `gemini-1.5-flash`, `gpt-4o`).
   - **Enabled** (centang untuk aktifkan provider).
5. Simpan. Provider baru akan segera terdaftar di daftar tersedia dan bisa dipilih dalam antarmuka chat.

### Secara Manual (Edit File `.env` atau `providers.json.enc`)

Jika menggunakan file konfigurasi terenkripsi (`data/providers.json.enc`):

```json
{
  "providers": [
    {
      "name": "Gemini",
      "apiKey": "YOUR_GOOGLE_API_KEY",
      "roles": ["chat", "embedding"],
      "models": ["gemini-1.5-flash"],
      "enabled": true
    },
    {
      "name": "Mistral",
      "apiKey": "YOUR_MISTRAL_API_KEY",
      "roles": ["chat"],
      "models": ["mistral-large-2402"],
      "enabled": true
    }
  ]
}
```

Setelah diedit, jalankan ulang server untuk memuat konfigurasi baru.

## 2. Mengganti Provider Utama

Untuk mengubah provider yang digunakan secara default (misal: dari Gemini ke Mistral):

1. Dalam Admin Panel, nonaktifkan provider lama (`enabled: false`).
2. Aktifkan provider baru dan pastikan API Key-nya valid.
3. Atur urutan prioritas di dalam konfigurasi; sistem akan mencoba provider pertama, dan jika gagal (tidak ada kunci, error jaringan, dll) akan otomatis ke provider berikutnya.

## 3. Cara Kerja Sistem Fallback

Fungsi `callWithFallback` di `lib/providers.js` melakukan:

1. **Mengambil daftar provider** yang sesuai role dan `enabled=true` serta memiliki `apiKey` yang valid (panjang > 5 karakter).
2. **Mencoba pemanggilan** ke provider pertama.
3. Jika pemanggilan menghasilkan error (contoh: `401 Unauthorized`, `timeout`, atau tidak ada kunci), sistem **otomatis pindah ke provider berikutnya** dalam daftar.
4. Prosesulang hingga salah satu provider berhasil merespons atau **habis daftar provider**, maka respons fallback kalimat standar:
   > *"Wah, info itu belum ada di buku catatan SIVT nih. Coba hubungi petugas langsung ya via WA 0812-3456-7890 atau telepon (0274) 123456, atau datang langsung ke kantor!"*
5. **Logging**: Setiap kali terjadi fallback, pesan dicatat ke konsol dan boleh juga disimpan ke tabel `notifications` sebagai info.

## 4. Menambahkan Provider Baru untuk Embedding

Embedding digunakan untuk pencarian vektor dalam Hybrid RAG. Pastikan provider memiliki role `embedding` dan API key valid.

Contoh konfigurasi untuk embedding provider:

```json
{
  "name": "OpenAI",
  "apiKey": "sk-....",
  "roles": ["embedding"],
  "models": ["text-embedding-3-small"],
  "enabled": true
}
```

Setelah ditambahkan, sistem akan otomatis mendeteksi provider embedding aktif saat `buildRAGIndex` dijalankan (lihat `lib/rag-hybrid.js` baris 617-632).

## 5. Tips & Best Practices

- **Jangan menyimpan API key langsung di kode sumber**; gunakan `.env` atau database terenkripsi.
- **Batasi jumlah provider aktif** untuk menghindari delay pemilihan; hanya aktifkan yang paling mungkin digunakan.
- **Test fallback** dengan mematikan salah satu provider (misal: remove API key) dan pastikan sistem pindah ke provider lain tanpa error pengguna.
- **Catati penggunaan kuota** masing-masing provider, terutama untuk model berbayar.

---
