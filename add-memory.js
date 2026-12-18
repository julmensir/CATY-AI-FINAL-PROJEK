const fs = require('fs');
let content = fs.readFileSync('index.js', 'utf-8');
const memoryCode = `
// ============================================================
// MEMORY AI ENDPOINTS (FIXED)
// ============================================================
app.get('/api/admin/memory', authAdmin, (req, res) => {
    res.json({
        total: memoryItems.length,
        items: memoryItems.map(m => ({
            timestamp: m.timestamp,
            title: m.title,
            question: m.question,
            variants: m.variants || [],
            answer: m.answer,
            hit: m.hit,
            keywords: m.keywords || []
        }))
    });
});

app.get('/api/admin/memory/:index', authAdmin, (req, res) => {
    const idx = parseInt(req.params.index);
    if (isNaN(idx) || idx < 0 || idx >= memoryItems.length) {
        return res.status(404).json({ success: false, message: 'Memori tidak ditemukan' });
    }
    const m = memoryItems[idx];
    res.json({
        success: true,
        item: {
            timestamp: m.timestamp,
            title: m.title,
            question: m.question,
            variants: m.variants || [],
            answer: m.answer,
            hit: m.hit,
            keywords: m.keywords || []
        }
    });
});

app.post('/api/admin/memory/update', authAdmin, (req, res) => {
    try {
        const { index, question, answer, variants, keywords } = req.body;
        if (index < 0 || index >= memoryItems.length) {
            return res.json({ success: false, message: 'Indeks memori tidak valid' });
        }
        memoryItems[index].question = question;
        memoryItems[index].answer = answer;
        memoryItems[index].variants = variants ? variants.split(',').map(s => s.trim()).filter(Boolean) : [];
        memoryItems[index].keywords = keywords ? keywords.split(',').map(s => s.trim()).filter(Boolean) : [];
        memorySave();
        res.json({ success: true, total: memoryItems.length });
    } catch (e) {
        console.error('[MEMORY-UPDATE] Error:', e.message);
        res.status(500).json({ success: false, message: e.message });
    }
});

app.post('/api/admin/memory/delete', authAdmin, (req, res) => {
    try {
        const { index } = req.body;
        if (index < 0 || index >= memoryItems.length) {
            return res.json({ success: false, message: 'Indeks memori tidak valid' });
        }
        memoryItems.splice(index, 1);
        memorySave();
        res.json({ success: true, total: memoryItems.length });
    } catch (e) {
        console.error('[MEMORY-DELETE] Error:', e.message);
        res.status(500).json({ success: false, message: e.message });
    }
});

app.post('/api/admin/memory/clear', authAdmin, (req, res) => {
    memoryItems = [];
    memorySave();
    res.json({ success: true, total: 0 });
});

app.post('/api/admin/memory/reload', authAdmin, (req, res) => {
    memoryLoad();
    res.json({ success: true, total: memoryItems.length });
});
`;

if (!content.includes('/api/admin/memory')) {
    content += memoryCode;
    fs.writeFileSync('index.js', content, 'utf-8');
    console.log('Memory endpoints added successfully!');
} else {
    console.log('Memory endpoints already exist.');
}
