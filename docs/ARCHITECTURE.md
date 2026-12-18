# Arsitekat Sistem CATY

## Alur Data Utama

CATY mengikuti alur data berikut dari pengguna (warsa) hingga respons AI:

1. **Warga** mengakses aplikasi melalui frontend (web PWA / browser).
2. **Frontend** (HTML/JS) mengirim pertanyaan ke **Backend** melalui REST API (`/api/chat`).
3. **Backend** (index.js) melakukan proses:
   - Validasi sesi pengguna.
   - Pencarian knowledge base melalui **Hybrid RAG**:
     - Langsung BM25 berdasarkan kunci kata.
     - Jika ada embedding provider yang aktif, pencarian vektor juga dilakukan.
   - Hasil pencarian (chunks relevan) dikirim ke **Provider AI** (Gemini, OpenAI, Groq, dll) melalui fungsi `callWithFallback`.
   - Jika provider utama gagal atau tidak memiliki API key, sistem **fallback** ke provider cadang berikutnya sesuai konfigurasi role.
   - Respons dari AI dikirim kembali ke frontend.
4. **Data tambahan** disimpan ke **PostgreSQL**:
   - Riwayat percakapan (`sessions` & `messages`).
   - Pertanyaan yang belum terjawab (`unanswered_questions`) untuk enrichment memori.
   - Konfigurasi provider AI (`providers` table).
   - Notifikasi & statistik sistem.
5. **Knowledge Graph** (graph-engine) enrichment: setiap chunk knowledge ditambahkan ke grafo yang merepresentasikan hubungan konsep (misal: "hari libur" → "tutup", "nikah" → "melibatkan"). Graf ini digunakan untuk improve konteks serta dashboard visual.

## Diagram Alur (teks)

```
[Warga] --> (HTTP) --> [Frontend] --> (API) --> [Backend]
          --> [Hybrid RAG (BM25 + Embedding)]
          --> [Call Provider AI (Multi-Provider + Fallback)]
          --> [PostgreSQL (Sessions, Memory, Providers)]
          --> [Knowledge Graph Enricher]
          --> Respons --> [Frontend] --> [Warga]
```

## Komponen Utama

- **Frontend**: `admin-public/` dan `public/` — antarmuka warga dan admin.
- **Backend**: `index.js` — Express app, routing, middleware.
- **Hybrid RAG**: `lib/rag-hybrid.js`, `lib/rag-bm25.js`, `lib/rag-embedding.js`.
- **Provider AI**: `lib/providers.js` — pengelolaan multi provider serta fallback.
- **Knowledge Graph**: `lib/graph-engine.js` — menyimpan node & edge.
- **Database**: PostgreSQL — tables: `sessions`, `messages`, `unanswered_questions`, `providers`, `notifications`, dll.
- **Konfigurasi**: `data/config.json`, `data/providers.json.enc`.

---
