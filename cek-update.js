// cek-update.js
import fetch from 'node-fetch';

(async () => {
  try {
    // 1. Login
    const loginRes = await fetch('http://localhost:3000/api/admin/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'admin123' })
    });
    const loginData = await loginRes.json();
    console.log('1. Login:', loginData.success ? 'BERHASIL' : 'GAGAL');
    if (!loginData.success) {
      console.log('Pesan:', loginData.message);
      return;
    }

    const token = loginData.token;

    // 2. Update Model Provider Index 0 (Mistral AI)
    const updateRes = await fetch('http://localhost:3000/api/admin/providers/update-models', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': 'Bearer ' + token
      },
      body: JSON.stringify({
        index: 0,
        models: ['open-mistral-nemo', 'mistral-small-latest'],
        embeddingModels: ['mistral-embed']
      })
    });

    const updateData = await updateRes.json();
    console.log('2. Update Model:', updateData.success ? 'BERHASIL' : 'GAGAL');
    console.log('   Respons:', JSON.stringify(updateData, null, 2));

  } catch (err) {
    console.error('ERROR:', err.message);
  }
})();