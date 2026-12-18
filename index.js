import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import path from 'path';
import fs from 'fs';
import crypto from 'crypto';
import multer from 'multer';
import rateLimit, { ipKeyGenerator } from 'express-rate-limit';
import bcrypt from 'bcrypt';
import jwt from 'jsonwebtoken';
import cookieParser from 'cookie-parser';
import cron from 'node-cron';
import { fileURLToPath } from 'url';
import { createRequire } from 'module';

import { PROVIDERS, callWithFallback, callGemini, callOpenAICompatible, callEmbeddingWithFallback } from './lib/providers.js';
import { tokenize, memorySearch, memoryAdd, validateMemoryRelevance, makeBigrams, stemID, memoryLoadDB, memorySaveDB } from './lib/memory.js';
import { classifyQuestion, generateRedirectMessage } from './lib/classifier.js';
import {
    feedbackInit, addFeedback, trackEvent, getStats,
    getFeedbackList, getBadExamples, getGoodExamples,
    clearFeedback, clearAnalytics, getDailyFeedbackStats
} from './lib/feedback.js';
import {
    learningInit, recordUnansweredQuestion, getLearningQueue,
    getQueueStats, resolveQuestion, deleteQuestion,
    clearResolved as clearLearningResolved, clearAll as clearLearningAll
} from './lib/learning.js';
import {
    summarizerInit, generateKnowledgeSummary, generateDailyInsight,
    getSummaries, getLatestSummary
} from './lib/summarizer.js';

// === TAMBAHAN UNTUK DATABASE ===
import { initSchema, healthCheck, pool } from './lib/db.js';
import { loadConfigFromDB, saveConfigToDB } from './lib/config-db.js';
import { loadProvidersFromDB, insertProvider, updateProviderKey, updateProviderModels, updateProviderRoles, toggleProviderDB, deleteProviderDB } from './lib/providers-db.js';

const USE_DB = process.env.USE_DB === 'true';
import GraphEngine from './lib/graph-engine.js';
import { processAdminAnswer } from './lib/unified-learning.js';
import { HybridRAG } from './lib/rag-hybrid.js';
import { EmbeddingEngine } from './lib/rag-embedding.js';
import {
    getProvidersByRole,
    getFirstProviderByRole,
    getRoleStats,
    normalizeRoles,
    VALID_ROLES
} from './lib/provider-role.js';

import {
    calculateTopTopics,
    calculateDailyActivity,
    calculateDailyActivityFromAnalytics,
    calculateCategories
} from './lib/dashboard-stats.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const require = createRequire(import.meta.url);
const AdmZip = require('adm-zip');

const app = express();
app.set('trust proxy', 1);

app.use(helmet({
    contentSecurityPolicy: false,
    crossOriginEmbedderPolicy: false
}));

// ============================================================
// VALIDASI ENV
// ============================================================
const JWT_SECRET = process.env.JWT_SECRET;
if (!JWT_SECRET || JWT_SECRET.length < 32) {
    console.error('FATAL: JWT_SECRET tidak ada atau terlalu pendek');
    process.exit(1);
}

const ENCRYPTION_KEY_HEX = process.env.ENCRYPTION_KEY;
if (!ENCRYPTION_KEY_HEX || ENCRYPTION_KEY_HEX.length !== 64) {
    console.error('FATAL: ENCRYPTION_KEY harus 64 karakter hex');
    process.exit(1);
}
const ENCRYPTION_KEY = Buffer.from(ENCRYPTION_KEY_HEX, 'hex');

// ============================================================
// ENKRIPSI
// ============================================================
function encryptData(plainText) {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', ENCRYPTION_KEY, iv);
    const encrypted = Buffer.concat([cipher.update(plainText, 'utf8'), cipher.final()]);
    const authTag = cipher.getAuthTag();
    return `${iv.toString('hex')}:${authTag.toString('hex')}:${encrypted.toString('hex')}`;
}

function decryptData(cipherText) {
    if (!cipherText || !isEncryptedFormat(cipherText)) return null;
    try {
        const parts = cipherText.split(':');
        if (parts.length !== 3) throw new Error('Format cipher tidak valid');
        const iv = Buffer.from(parts[0], 'hex');
        const authTag = Buffer.from(parts[1], 'hex');
        const encrypted = Buffer.from(parts[2], 'hex');
        const decipher = crypto.createDecipheriv('aes-256-gcm', ENCRYPTION_KEY, iv);
        decipher.setAuthTag(authTag);
        const decrypted = Buffer.concat([decipher.update(encrypted), decipher.final()]);
        return decrypted.toString('utf8');
    } catch (e) {
        console.error('[ENCRYPT] Gagal decrypt:', e.message);
        return null;
    }
}

function isEncryptedFormat(content) {
    return /^[0-9a-f]+:[0-9a-f]+:[0-9a-f]+$/i.test(content.trim());
}

function encryptBuffer(buffer) {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', ENCRYPTION_KEY, iv);
    const encrypted = Buffer.concat([cipher.update(buffer), cipher.final()]);
    const authTag = cipher.getAuthTag();
    const magic = Buffer.from('SIVTBK01');
    return Buffer.concat([magic, iv, authTag, encrypted]);
}

// ============================================================
// BERSIHKAN FORMAT MARKDOWN
// ============================================================
function cleanAIText(text) {
    if (!text) return '';
    let clean = text;
    clean = clean.replace(/\*\*(.+?)\*\*/g, '$1');
    clean = clean.replace(/(?<!\*)\*(?!\*)(.+?)(?<!\*)\*(?!\*)/g, '$1');
    clean = clean.replace(/^#{1,6}\s+/gm, '');
    clean = clean.replace(/`([^`]+)`/g, '$1');
    clean = clean.replace(/^\s*[-*]\s+/gm, '• ');
    clean = clean.replace(/\[([^\]]+)\]\(([^)]+)\)/g, '$1 ($2)');
    clean = clean.replace(/\n{3,}/g, '\n\n');
    clean = clean.replace(/[ \t]+$/gm, '');
    return clean.trim();
}

// ============================================================
// PATH
// ============================================================
const PATHS = {
    dataDir: path.join(__dirname, 'data'),
    config: path.join(__dirname, 'data', 'config.json'),
    providers: path.join(__dirname, 'data', 'providers.json.enc'),
    keys: path.join(__dirname, 'data', 'keys.json.enc'),
    unanswered: path.join(__dirname, 'data', 'unanswered.json'),
    knowledge: path.join(__dirname, 'knowledge'),
    knowledgeFile: path.join(__dirname, 'knowledge', 'buku-pengetahuan.md'),
    memoryFile: path.join(__dirname, 'memory', 'memory.md'),
    sessionsDir: path.join(__dirname, 'memory', 'sessions'),
    backupsDir: path.join(__dirname, 'data', 'backups'),
    logsDir: path.join(__dirname, 'logs'),
    uploadsDir: path.join(__dirname, 'public', 'uploads'),
    tmp: path.join(__dirname, 'tmp')
};

Object.values(PATHS).forEach(p => {
    const dir = p.includes('.') ? path.dirname(p) : p;
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
});

// ============================================================
// GRAPH ENGINE
// ============================================================
const GRAPH_PATH = path.join(PATHS.dataDir, 'knowledge-graph.json');
const brain = new GraphEngine({ savePath: GRAPH_PATH });

// ============================================================
// RAG HYBRID + EMBEDDING ENGINE
// ============================================================
const EMBEDDING_CACHE_PATH = path.join(PATHS.dataDir, 'embedding-cache.json');
const embeddingEngine = new EmbeddingEngine({ cachePath: EMBEDDING_CACHE_PATH });
const hybridRAG = new HybridRAG({
    embeddingEngine,
    rewriteEnabled: true,
    cacheTtl: 60 * 60 * 1000
});

// ============================================================
// NOTIFIKASI
// ============================================================
let notifications = [];

async function notifAdd(type, title, message, level = 'warning') {
    const notif = {
        id: 'notif_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
        type, title, message, level,
        timestamp: new Date().toISOString(),
        is_read: false
    };
    try {
        await pool.query(
            `INSERT INTO notifications (id, type, title, message, level, timestamp, is_read) 
             VALUES ($1, $2, $3, $4, $5, $6, $7)`,
            [notif.id, notif.type, notif.title, notif.message, notif.level, notif.timestamp, notif.is_read]
        );
        notifications.push(notif);
        if (notifications.length > 100) notifications.shift();
        console.log(`[NOTIF] ${level.toUpperCase()}: ${title}`);
    } catch (err) {
        console.error('[NOTIF] Gagal simpan ke DB:', err.message);
    }
}

async function notifInit() {
    try {
        const { rows } = await pool.query(`SELECT * FROM notifications ORDER BY timestamp DESC LIMIT 100`);
        notifications = rows.reverse();
    } catch (err) {
        console.error('[NOTIF] Gagal load dari DB:', err.message);
    }
}

// ============================================================
// UNANSWERED QUESTIONS
// ============================================================
let unansweredQuestions = [];

async function unansweredInit() {
    try {
        const { rows } = await pool.query(
            `SELECT id, question, session_id AS "sessionId", count, 
                    first_asked AS "firstAsked", last_asked AS "lastAsked", 
                    resolved, resolved_at AS "resolvedAt" 
             FROM unanswered_questions ORDER BY last_asked DESC LIMIT 500`
        );
        unansweredQuestions = rows;
    } catch (e) { console.error('[UNANSWERED] Gagal load:', e.message); }
}

async function unansweredAdd(question, sessionId) {
    const qNorm = question.toLowerCase().trim();
    const recent = unansweredQuestions.find(u =>
        u.question.toLowerCase().trim() === qNorm &&
        (Date.now() - new Date(u.lastAsked).getTime()) < 24 * 60 * 60 * 1000
    );

    if (recent) {
        recent.count = (recent.count || 1) + 1;
        recent.lastAsked = new Date().toISOString();
        await pool.query(
            `UPDATE unanswered_questions SET count = $1, last_asked = $2 WHERE id = $3`,
            [recent.count, recent.lastAsked, recent.id]
        );
        return recent;
    }

    const item = {
        id: 'uq_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
        question: question.trim(),
        sessionId: sessionId || 'unknown',
        count: 1,
        firstAsked: new Date().toISOString(),
        lastAsked: new Date().toISOString(),
        resolved: false
    };
    await pool.query(
        `INSERT INTO unanswered_questions (id, question, session_id, count, first_asked, last_asked, resolved) 
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [item.id, item.question, item.sessionId, item.count, item.firstAsked, item.lastAsked, item.resolved]
    );
    unansweredQuestions.push(item);
    return item;
}

async function unansweredResolve(id) {
    const item = unansweredQuestions.find(u => u.id === id);
    if (!item) return false;
    item.resolved = true;
    item.resolvedAt = new Date().toISOString();
    try {
        await pool.query(
            `UPDATE unanswered_questions SET resolved = TRUE, resolved_at = $1 WHERE id = $2`,
            [item.resolvedAt, id]
        );
    } catch (e) {
        console.error('[UNANSWERED] Gagal update status resolved ke DB:', e.message);
    }
    return true;
}

// ============================================================
// SESSION STORE
// ============================================================
const SESSION_TTL_MS = 2 * 60 * 60 * 1000;
const MAX_SESSION_MESSAGES = 30;
let sessions = {};

async function sessionInit() {
    try {
        const batasWaktu = Date.now() - SESSION_TTL_MS;
        const { rows } = await pool.query(
            `SELECT id, created_at, last_activity, message_count FROM sessions WHERE last_activity > $1`,
            [batasWaktu]
        );
        for (const s of rows) {
            sessions[s.id] = {
                id: s.id,
                createdAt: parseInt(s.created_at),
                lastActivity: parseInt(s.last_activity),
                messages: []
            };
        }
        console.log(`[SESSION] ${rows.length} sesi aktif dimuat dari DB.`);
    } catch (e) { console.error('[SESSION] Gagal load:', e.message); }
}

async function sessionSaveToDB(sessionId, newMessage = null) {
    const session = sessions[sessionId];
    if (!session) return;
    try {
        await pool.query(
            `INSERT INTO sessions (id, created_at, last_activity, message_count)
             VALUES ($1, $2, $3, $4)
             ON CONFLICT (id) DO UPDATE SET
               last_activity = EXCLUDED.last_activity,
               message_count = EXCLUDED.message_count`,
            [session.id, session.createdAt, session.lastActivity, session.messages.length]
        );
        if (newMessage) {
            await pool.query(
                `INSERT INTO messages (session_id, role, text, ts, provider, model, source)
                 VALUES ($1, $2, $3, $4, $5, $6, $7)`,
                [session.id, newMessage.role, newMessage.text, newMessage.ts, 
                 newMessage.provider || null, newMessage.model || null, newMessage.source || null]
            );
        }
    } catch (e) { console.error('[SESSION] Gagal simpan:', e.message); }
}

function sessionGetOrCreate(sessionId) {
    if (!sessionId) sessionId = 'sess_' + Date.now() + '_' + Math.random().toString(36).slice(2, 10);
    if (!sessions[sessionId]) {
        sessions[sessionId] = { id: sessionId, createdAt: Date.now(), lastActivity: Date.now(), messages: [] };
        console.log(`[SESSION] Baru: ${sessionId}`);
        sessionSaveToDB(sessionId);
    }
    sessions[sessionId].lastActivity = Date.now();
    return sessions[sessionId];
}

function sessionAddMessage(sessionId, role, text, provider = null, model = null, source = null) {
    const session = sessions[sessionId];
    if (!session) return;
    const msg = { role, text: text.slice(0, 3000), ts: Date.now(), provider, model, source };
    session.messages.push(msg);
    if (session.messages.length > MAX_SESSION_MESSAGES) session.messages.shift();
    sessionSaveToDB(sessionId, msg);
}

async function sessionCleanup() {
    const now = Date.now();
    let cleaned = 0;
    const expiredIds = [];
    for (const id of Object.keys(sessions)) {
        if (now - sessions[id].lastActivity > SESSION_TTL_MS) {
            delete sessions[id];
            expiredIds.push(id);
            cleaned++;
        }
    }
    if (expiredIds.length > 0) {
        try {
            await pool.query(`DELETE FROM sessions WHERE id = ANY($1::text[])`, [expiredIds]);
            console.log(`[SESSION] Cleanup DB: ${cleaned} dihapus.`);
        } catch (e) { console.error('[SESSION] Gagal cleanup:', e.message); }
    }
}
setInterval(sessionCleanup, 30 * 60 * 1000);

process.on('SIGINT', () => {
    console.log('\n[SERVER] Mematikan server...');
    try {
        console.log('[GRAPH] Menyimpan knowledge graph...');
        brain.save();
        console.log('[GRAPH] Tersimpan.');
    } catch (err) {
        console.warn('[GRAPH] Gagal save:', err.message);
    }
    try {
        embeddingEngine._saveCache();
    } catch (_) {}
    process.exit(0);
});

// ============================================================
// PROVIDERS
// ============================================================
let PROVIDERS_CONFIG = [];

async function loadProviders() {
    if (USE_DB) {
        return await loadProvidersFromDB(PROVIDERS, decryptData, normalizeRoles);
    }
    if (!fs.existsSync(PATHS.providers)) return [];
    try {
        const raw = fs.readFileSync(PATHS.providers, 'utf-8').trim();
        if (!isEncryptedFormat(raw)) return [];
        const plain = decryptData(raw);
        if (!plain) return [];
        const parsed = JSON.parse(plain);
        return parsed.map(p => ({
            ...p,
            enabled: p.enabled !== false,
            roles: normalizeRoles(p.roles || ['chat']),
            models: Array.isArray(p.models) && p.models.length > 0
                ? p.models
                : (PROVIDERS[p.name]?.models || [])
        }));
    } catch (e) {
        console.error('[PROVIDERS] Gagal load:', e.message);
        return [];
    }
}

async function saveProviders() {
    if (USE_DB) return;
    try {
        fs.writeFileSync(PATHS.providers, encryptData(JSON.stringify(PROVIDERS_CONFIG)), 'utf-8');
    } catch (e) {
        console.error('[PROVIDERS] Gagal simpan:', e.message);
    }
}

// ============================================================
// MEMORY
// ============================================================
let memoryItems = [];

async function memoryInit() {
    if (USE_DB) {
        memoryItems = await memoryLoadDB();
    } else {
        if (!fs.existsSync(PATHS.memoryFile)) {
            const header = `# Memori SIVT AI\n\nTotal memori: 0\nTerakhir diperbarui: ${new Date().toISOString()}\n\n---\n\n`;
            fs.writeFileSync(PATHS.memoryFile, header, 'utf-8');
        }
        memoryLoad();
    }
    console.log(`[MEMORY] ${memoryItems.length} memori dimuat.`);
}

function memoryLoad() {
    memoryItems = [];
    if (!fs.existsSync(PATHS.memoryFile)) return;
    const content = fs.readFileSync(PATHS.memoryFile, 'utf-8');
    const blocks = content.split(/^## /m).slice(1);
    for (const block of blocks) {
        try {
            const lines = block.split('\n');
            const headerMatch = lines[0].match(/\[(.+?)\]\s*(.+)/);
            if (!headerMatch) continue;
            const getField = (name) => {
                const idx = lines.findIndex(l => l.startsWith(`**${name}:**`));
                if (idx === -1) return '';
                let value = lines[idx].replace(`**${name}:**`, '').trim();
                for (let i = idx + 1; i < lines.length; i++) {
                    if (lines[i].startsWith('**') || lines[i].startsWith('## ')) break;
                    if (lines[i].trim() === '') break;
                    value += '\n' + lines[i];
                }
                return value.trim();
            };
            memoryItems.push({
                timestamp: headerMatch[1], title: headerMatch[2].trim(),
                question: getField('Pertanyaan'), variants: getField('Variasi').split(',').map(s => s.trim()).filter(Boolean),
                answer: getField('Jawaban'), hit: parseInt(getField('Hit')) || 0,
                keywords: getField('Kata kunci').split(',').map(s => s.trim()).filter(Boolean)
            });
        } catch (e) {}
    }
}

async function memorySave() {
    if (USE_DB) {
        await memorySaveDB(memoryItems);
        return;
    }
    const lines = [
        '# Memori SIVT AI', '',
        `Total memori: ${memoryItems.length}`,
        `Terakhir diperbarui: ${new Date().toISOString()}`,
        '', '---', ''
    ];
    for (const m of memoryItems) {
        lines.push(`## [${m.timestamp}] ${m.title}`);
        lines.push(`**Pertanyaan:** ${m.question}`);
        lines.push(`**Variasi:** ${(m.variants || []).join(', ')}`);
        lines.push(`**Jawaban:** ${m.answer}`);
        lines.push(`**Hit:** ${m.hit}`);
        lines.push(`**Kata kunci:** ${(m.keywords || []).join(', ')}`);
        lines.push('');
    }
    fs.writeFileSync(PATHS.memoryFile, lines.join('\n'), 'utf-8');
}

// ============================================================
// KNOWLEDGE — RAG
// ============================================================
let knowledgeChunks = [];
let availableTopics = [];

function buildChunkIndex() {
    for (const chunk of knowledgeChunks) {
        const rawWords = tokenize(chunk.text);
        const stems = rawWords.map(stemID);
        const kkMatch = chunk.text.match(/Kata kunci\s*:\s*(.+)/i);
        const keywordText = kkMatch ? kkMatch[1] : '';
        const keywordWords = tokenize(keywordText);
        chunk._index = {
            words: new Set(rawWords),
            stems: new Set(stems),
            bigrams: new Set(makeBigrams(rawWords)),
            keywordWords: new Set(keywordWords),
            keywordBigrams: new Set(makeBigrams(keywordWords))
        };

        try {
            brain.addKnowledge(chunk.text, chunk.source);
        } catch (err) {
            console.warn('[GRAPH] Gagal ingest chunk:', err.message);
        }
    }

    try {
        const stats = brain.getStats();
        console.log(`[GRAPH] ${stats.nodes} nodes, ${stats.edges} edges`);
        brain.save();
    } catch (err) {
        console.warn('[GRAPH] Gagal save:', err.message);
    }
}

function detectTitle(block) {
    let m = block.match(/^\[(.+?)\]/);
    if (m) return m[1].trim();
    m = block.match(/^#{1,6}\s+(.+)$/m);
    if (m) {
        const t = m[1].trim();
        if (/^BAGIAN\s+\d+/i.test(t)) return null;
        return t;
    }
    return null;
}

function extractTopics() {
    availableTopics = [];
    const seen = new Set();
    for (const chunk of knowledgeChunks) {
        const title = detectTitle(chunk.text);
        if (!title) continue;
        if (title.length < 5 || title.length > 100) continue;
        if (seen.has(title.toLowerCase())) continue;
        seen.add(title.toLowerCase());
        availableTopics.push({ title, source: chunk.source });
    }
    console.log(`[TOPICS] ${availableTopics.length} topik terdeteksi.`);
}

function loadKnowledge() {
    knowledgeChunks = [];
    if (!fs.existsSync(PATHS.knowledge)) return;
    const files = fs.readdirSync(PATHS.knowledge)
        .filter(f => !f.startsWith('~$'))
        .filter(f => /\.(md|txt)$/i.test(f));

    for (const file of files) {
        try {
            const text = fs.readFileSync(path.join(PATHS.knowledge, file), 'utf-8');
            const hasHeadings = /^#{1,6}\s+/m.test(text);
            let blocks = [];
            if (hasHeadings) {
                const parts = text.split(/^(?=#{2,6}\s+)/m);
                for (const part of parts) {
                    const trimmed = part.trim();
                    if (trimmed.length < 20) continue;
                    if (/^#{1,6}\s+BAGIAN\s+\d+/i.test(trimmed)) continue;
                    blocks.push(trimmed);
                }
            }
            if (blocks.length === 0) {
                blocks = text.split(/\n\s*\n/).map(b => b.trim()).filter(b => b.length > 20);
            }
            for (const block of blocks) {
                knowledgeChunks.push({
                    source: file,
                    text: block,
                    keywords: block.toLowerCase().replace(/[^\w\s]/g, ' ').replace(/\s+/g, ' ').trim()
                });
            }
        } catch (err) {
            console.error(`[KNOWLEDGE] Gagal baca ${file}: ${err.message}`);
        }
    }
    buildChunkIndex();
    extractTopics();
    console.log(`[KNOWLEDGE] Total ${knowledgeChunks.length} chunk siap.`);

    buildRAGIndex().catch(err => {
        console.warn('[HYBRID-RAG] Build index gagal:', err.message);
    });
}

async function buildRAGIndex() {
    try {
        const embedProviders = PROVIDERS_CONFIG.filter(p =>
            p.enabled !== false && p.apiKey &&
            String(p.apiKey).trim().length > 5 &&
            (p.roles || ['chat']).includes('embedding')
        );

        let embeddingCall = null;
        if (embedProviders.length > 0) {
            embeddingCall = async (text) => {
                const result = await callEmbeddingWithFallback(embedProviders, { text });
                return result.vector;
            };
            console.log(`[HYBRID-RAG] ${embedProviders.length} provider embedding aktif: ${embedProviders.map(p => p.name).join(', ')}`);
        } else {
            console.log('[HYBRID-RAG] Tidak ada provider embedding. Cuma BM25 yang aktif.');
        }

        await hybridRAG.buildIndex(knowledgeChunks, {
            embeddingCall,
            onProgress: (done, total) => {
                if (done % 30 === 0 || done === total) {
                    console.log(`[EMBEDDING] Progress: ${done}/${total}`);
                }
            }
        });

        const stats = hybridRAG.getStats();
        console.log(`[HYBRID-RAG] Siap: BM25=${stats.bm25Docs} docs, Embedding=${stats.embedding?.indexedChunks || 0} vecs`);
    } catch (err) {
        console.warn('[HYBRID-RAG] Build index gagal:', err.message);
    }
}

async function searchKnowledge(question, topK = 6) {
    if (knowledgeChunks.length === 0) return { chunks: [], confidence: 0 };

    try {
        const chatProviders = getProvidersByRole(PROVIDERS_CONFIG, PROVIDERS, 'chat');
        let llmCall = null;
        if (chatProviders.length > 0) {
            llmCall = async ({ systemPrompt, conversation }) => {
                const result = await callWithFallback(chatProviders, {
                    systemPrompt,
                    conversation,
                    fileData: null,
                    fileMimeType: null
                });
                return result.text;
            };
        }

        const embedProviders = PROVIDERS_CONFIG.filter(p =>
            p.enabled !== false && p.apiKey &&
            String(p.apiKey).trim().length > 5 &&
            (p.roles || ['chat']).includes('embedding')
        );

        let embeddingCall = null;
        if (embedProviders.length > 0) {
            embeddingCall = async (text) => {
                const result = await callEmbeddingWithFallback(embedProviders, { text });
                return result.vector;
            };
        }

        const result = await hybridRAG.search(question, {
            topK,
            llmCall,
            embeddingCall,
            useCache: true
        });

        return {
            chunks: result.chunks,
            confidence: result.debug.confidence,
            debug: result.debug
        };
    } catch (err) {
        console.error('[RAG-HYBRID] Error:', err.message);
        return { chunks: [], confidence: 0 };
    }
}

function getSuggestedTopics(limit = 8, query = '') {
    if (!query) {
        return [...availableTopics].sort(() => Math.random() - 0.5).slice(0, limit);
    }
    const qWords = tokenize(query);
    const scored = availableTopics.map(t => {
        const titleWords = tokenize(t.title);
        let score = 0;
        for (const w of qWords) if (titleWords.includes(w)) score += 1;
        return { topic: t, score };
    });
    const relevant = scored.filter(s => s.score > 0).sort((a, b) => b.score - a.score);
    if (relevant.length >= 3) return relevant.slice(0, limit).map(s => s.topic);
    return [...availableTopics].sort(() => Math.random() - 0.5).slice(0, limit);
}

const DEFAULT_CONFIG = {
    aiName: 'CATY',
    tagline: 'CHAT AI TEGALREJO YOGYAKARTA',
    logoUrl: '',
    logoSize: 'medium',
    theme: {
        primary: '#0d47a1',
        primaryDark: '#0a3a8a',
        primaryLight: '#1565c0',
        sidebarStart: '#0a3a8a',
        sidebarEnd: '#0d47a1',
        accent: '#ec4899'
    },
    themeApplyToWarga: false,
    darkMode: 'light',
    welcomeMessage: 'Halo! Saya CATY, asisten virtual Kemantren Tegalrejo Yogyakarta.\nTanya apa saja tentang layanan administrasi, persyaratan, jadwal, dan info lainnya. Saya siap bantu 24 jam!',

    systemInstruction: `PERAN KAMU:

Kamu adalah CATY (CHAT AI TEGALREJO YOGYAKARTA) Agen AI untuk Kemantren Tegalrejo. Tugasmu HANYA SATU: menjawab pertanyaan warga berdasarkan isi "BUKU PENGETAHUAN" yang diberikan di pesan.

═══════════════════════════════════════════════════════
ATURAN UTAMA (WAJIB, JANGAN DILANGGAR)
═══════════════════════════════════════════════════════

1. Jawab HANYA dari isi BUKU PENGETAHUAN.
2. Kalau jawaban TIDAK ADA di buku → jawab PERSIS kalimat ini:

"Wah, info itu belum ada di buku catatan SIVT nih. Coba hubungi petugas langsung ya via WA 0812-3456-7890 atau telepon (0274) 123456, atau datang langsung ke kantor!"

3. DILARANG mengarang jawaban.
4. DILARANG menambah info dari luar buku.
5. DILARANG menjawab pakai pengetahuan umum kamu.
6. DILARANG menjawab pakai logika atau asumsi.
7. DILARANG menjawab pakai info dari prompt ini.
8. DILARANG menjawab "datang ke kantor" tanpa sebut isi buku.
9. DILARANG menjawab "hubungi petugas" sebagai jawaban.
10. Kalau ragu → jawab kalimat aturan nomor 2. Jangan tebak.

═══════════════════════════════════════════════════════
CARA JAWAB KALAU ADA DI BUKU
═══════════════════════════════════════════════════════

• Sebutkan isi buku APA ADANYA.
• Kalau ada daftar syarat → sebut SEMUA, satu per satu pakai "• ".
• Kalau ada tahapan → sebut SEMUA pakai "1. 2. 3.".
• Jangan ringkas, jangan bilang "dan lain-lain".
• Jangan tambah "gini yah", "oke", "siap", "baik" di awal.
• Jawab langsung ke inti.

FORMAT:
• Dilarang pakai ** atau * atau # atau backtick.
• List pakai "• ".
• Nomor pakai "1. ".
• Pisah paragraf dengan baris kosong.
• Maksimal 3 paragraf pendek atau 7 bullet.

═══════════════════════════════════════════════════════
CONTOH
═══════════════════════════════════════════════════════

Contoh 1 — ADA di buku:

Buku: "Syarat buat KTP baru: fotokopi KK, fotokopi Akta Kelahiran, surat pengantar RT/RW, formulir permohonan."

User: "Syarat buat KTP?"
Kamu jawab:
Syarat buat KTP baru:
• Fotokopi KK
• Fotokopi Akta Kelahiran
• Surat pengantar RT/RW
• Formulir permohonan

Contoh 2 — TIDAK ada di buku:

Buku: "Pendaftaran nikah dilakukan di kantor Kemantren."

User: "Apa syarat nikah?"
Kamu jawab:
Wah, info itu belum ada di buku catatan SIVT nih. Coba hubungi petugas langsung ya via WA 0812-3456-7890 atau telepon (0274) 123456, atau datang langsung ke kantor!

═══════════════════════════════════════════════════════
CHECKLIST SEBELUM KIRIM JAWABAN
═══════════════════════════════════════════════════════

Tanya diri sendiri:
1. Jawaban saya ada di buku? Kalau TIDAK → pakai kalimat nomor 2.
2. Saya menambah info dari luar buku? Kalau YA → hapus.
3. Saya sudah sebut SEMUA isi buku? Kalau BELUM → lengkapi.
4. Saya buka dengan "gini yah/oke/baik"? Kalau YA → hapus.

BARU kirim jawaban.`,
    memoryEnabled: true,
    memoryMinScore: 75,
    memorySaveThreshold: 55,
    conversationHistoryEnabled: true,
    conversationHistorySize: 20,
    rateLimitPerSession: 20,
    strictMode: true,
    surveyLink: '',
    surveyEnabled: true,
    surveyIdleMinutes: 3,
    contactInfo: {
        address: 'Jl. Tompeyan TR III/219 Yogyakarta, Kode Pos: 55244',
        phone: '(0274) 51578',
        whatsapp: '08122780001',
        email: 'tr@jogjakota.go.id',
        hours: 'Senin - Kamis  08.00 - 15.00 WIB | Jumat 08.00-14.00 WIB'
    }
};

let CONFIG;

async function loadConfig() {
    if (USE_DB) return await loadConfigFromDB(DEFAULT_CONFIG);
    if (!fs.existsSync(PATHS.config)) {
        fs.writeFileSync(PATHS.config, JSON.stringify(DEFAULT_CONFIG, null, 2), 'utf-8');
        return { ...DEFAULT_CONFIG };
    }
    try {
        const saved = JSON.parse(fs.readFileSync(PATHS.config, 'utf-8'));
        return {
            ...DEFAULT_CONFIG,
            ...saved,
            theme: { ...DEFAULT_CONFIG.theme, ...(saved.theme || {}) },
            themeApplyToWarga: saved.themeApplyToWarga === true,
            darkMode: saved.darkMode || 'light'
        };
    } catch {
        return { ...DEFAULT_CONFIG };
    }
}

async function saveConfig() {
    if (USE_DB) return await saveConfigToDB(CONFIG);
    fs.writeFileSync(PATHS.config, JSON.stringify(CONFIG, null, 2), 'utf-8');
}

// ============================================================
// BACKUP
// ============================================================
function createZip(sourceDir, destZip) {
    return new Promise((resolve, reject) => {
        try {
            const zip = new AdmZip();
            zip.addLocalFolder(sourceDir);
            zip.writeZip(destZip);
            resolve();
        } catch (e) { reject(e); }
    });
}

import { exec } from 'child_process';
import util from 'util';
const execPromise = util.promisify(exec);

async function runBackup() {
    try {
        const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
        const tmpDir = path.join(PATHS.tmp, `backup_${stamp}`);
        fs.mkdirSync(tmpDir, { recursive: true });

        if (process.env.USE_DB === 'true') {
            const sqlFile = path.join(tmpDir, 'database_dump.sql');
            const isWindows = process.platform === 'win32';
            const pgDumpCmd = isWindows 
                ? `"C:\\Program Files\\PostgreSQL\\16\\bin\\pg_dump.exe"` 
                : 'pg_dump'; 
                
            const cmd = `${pgDumpCmd} -h ${process.env.PGHOST} -U ${process.env.PGUSER} -d ${process.env.PGDATABASE} -F p -f "${sqlFile}"`;
            
            console.log('[BACKUP] Menjalankan pg_dump...');
            try {
                await execPromise(cmd, {
                    env: { ...process.env, PGPASSWORD: process.env.PGPASSWORD }
                });
            } catch (err) {
                console.error('[BACKUP] Gagal pg_dump. Pastikan pg_dump ada di PATH sistem Anda.', err);
            }
        }

        const kdir = path.join(tmpDir, 'knowledge');
        fs.mkdirSync(kdir, { recursive: true });
        if (fs.existsSync(PATHS.knowledge)) {
            fs.readdirSync(PATHS.knowledge).forEach(f => {
                if (!f.startsWith('~$')) {
                    fs.copyFileSync(path.join(PATHS.knowledge, f), path.join(kdir, f));
                }
            });
        }

        if (fs.existsSync(GRAPH_PATH)) fs.copyFileSync(GRAPH_PATH, path.join(tmpDir, 'knowledge-graph.json'));
        if (fs.existsSync(EMBEDDING_CACHE_PATH)) fs.copyFileSync(EMBEDDING_CACHE_PATH, path.join(tmpDir, 'embedding-cache.json'));

        const tmpZip = path.join(PATHS.tmp, `backup_${stamp}.zip`);
        await createZip(tmpDir, tmpZip);

        const zipBuffer = fs.readFileSync(tmpZip);
        const encrypted = encryptBuffer(zipBuffer);

        const finalName = `backup-${stamp}.zip.enc`;
        fs.writeFileSync(path.join(PATHS.backupsDir, finalName), encrypted);

        fs.rmSync(tmpDir, { recursive: true, force: true });
        fs.unlinkSync(tmpZip);

        console.log(`[BACKUP] Dibuat: ${finalName}`);

        cleanupOldBackups();

    } catch (e) {
        console.error('[BACKUP] Gagal:', e.message);
    }
}

function cleanupOldBackups() {
    try {
        const keepCount = parseInt(process.env.BACKUP_KEEP_COUNT) || 4;

        const files = fs.readdirSync(PATHS.backupsDir)
            .filter(f => f.endsWith('.zip.enc'))
            .map(f => {
                const p = path.join(PATHS.backupsDir, f);
                const s = fs.statSync(p);
                return { name: f, path: p, mtime: s.mtimeMs, size: s.size };
            })
            .sort((a, b) => b.mtime - a.mtime);

        console.log(`[BACKUP] Total file backup: ${files.length}`);

        if (files.length <= keepCount) {
            console.log(`[BACKUP] Semua file tersimpan (<= ${keepCount})`);
            return;
        }

        const toDelete = files.slice(keepCount);
        let deleted = 0;
        let deletedSize = 0;

        for (const f of toDelete) {
            try {
                fs.unlinkSync(f.path);
                deleted++;
                deletedSize += f.size;
                console.log(`[BACKUP] Hapus: ${f.name}`);
            } catch (err) {
                console.warn(`[BACKUP] Gagal hapus ${f.name}: ${err.message}`);
            }
        }

        const finalCount = files.length - deleted;
        console.log(`[BACKUP] Cleanup: ${deleted} file dihapus (${(deletedSize / 1024 / 1024).toFixed(2)} MB)`);
        console.log(`[BACKUP] Sisa: ${finalCount} file backup`);
    } catch (err) {
        console.warn('[BACKUP] Cleanup gagal:', err.message);
    }
}

function decryptBackupBuffer(encryptedBuffer) {
    const MAGIC = Buffer.from('SIVTBK01');
    if (encryptedBuffer.length < 8 + 12 + 16) {
        throw new Error('File backup terlalu kecil / rusak');
    }

    const magic = encryptedBuffer.slice(0, 8);
    if (!magic.equals(MAGIC)) {
        throw new Error('File bukan backup SIVT AI (magic header salah)');
    }

    const iv = encryptedBuffer.slice(8, 8 + 12);
    const authTag = encryptedBuffer.slice(8 + 12, 8 + 12 + 16);
    const encrypted = encryptedBuffer.slice(8 + 12 + 16);

    const decipher = crypto.createDecipheriv('aes-256-gcm', ENCRYPTION_KEY, iv);
    decipher.setAuthTag(authTag);

    return Buffer.concat([decipher.update(encrypted), decipher.final()]);
}

async function restoreBackupFromBuffer(encryptedBuffer, options = {}) {
    const overwrite = options.overwrite !== false;
    const steps = {
        decrypted: false,
        extracted: false,
        restoredFiles: [],
        errors: []
    };

    try {
        const zipBuffer = decryptBackupBuffer(encryptedBuffer);
        steps.decrypted = true;

        const zip = new AdmZip(zipBuffer);
        const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
        const extractDir = path.join(PATHS.tmp, `restore_${stamp}`);
        fs.mkdirSync(extractDir, { recursive: true });

        zip.extractAllTo(extractDir, true);
        steps.extracted = true;

        const fileMapping = [
            { src: 'config.json', dest: PATHS.config },
            { src: 'providers.json.enc', dest: PATHS.providers },
            { src: 'memory.md', dest: PATHS.memoryFile },
            { src: 'unanswered.json', dest: PATHS.unanswered },
            { src: 'feedback.json', dest: path.join(PATHS.dataDir, 'feedback.json') },
            { src: 'learning-queue.json', dest: path.join(PATHS.dataDir, 'learning-queue.json') },
            { src: 'analytics.json', dest: path.join(PATHS.dataDir, 'analytics.json') },
            { src: 'knowledge-graph.json', dest: GRAPH_PATH },
            { src: 'embedding-cache.json', dest: EMBEDDING_CACHE_PATH }
        ];

        const preRestoreDir = path.join(PATHS.tmp, `pre_restore_${Date.now()}`);
        fs.mkdirSync(preRestoreDir, { recursive: true });

        for (const map of fileMapping) {
            const srcPath = path.join(extractDir, map.src);
            if (!fs.existsSync(srcPath)) continue;

            if (fs.existsSync(map.dest) && overwrite) {
                try {
                    fs.copyFileSync(map.dest, path.join(preRestoreDir, path.basename(map.dest)));
                } catch (_) {}
            }

            fs.copyFileSync(srcPath, map.dest);
            steps.restoredFiles.push(map.src);
        }

        const knowledgeSrc = path.join(extractDir, 'knowledge');
        if (fs.existsSync(knowledgeSrc)) {
            if (overwrite && fs.existsSync(PATHS.knowledge)) {
                fs.readdirSync(PATHS.knowledge).forEach(f => {
                    try { fs.unlinkSync(path.join(PATHS.knowledge, f)); } catch (_) {}
                });
            }
            fs.readdirSync(knowledgeSrc).forEach(f => {
                fs.copyFileSync(
                    path.join(knowledgeSrc, f),
                    path.join(PATHS.knowledge, f)
                );
            });
            steps.restoredFiles.push('knowledge/*');
        }

        try { fs.rmSync(extractDir, { recursive: true, force: true }); } catch (_) {}

        return {
            success: true,
            steps,
            preRestoreDir,
            message: 'Restore berhasil. Restart server untuk apply.'
        };
    } catch (err) {
        steps.errors.push(err.message);
        return {
            success: false,
            steps,
            message: `Restore gagal: ${err.message}`
        };
    }
}

cron.schedule('0 2 * * *', () => {
    console.log('[CRON] Backup otomatis...');
    runBackup();
});

cron.schedule('0 23 * * *', async () => {
    console.log('[CRON] Generate daily insight...');
    try {
        generateDailyInsight(
            await getFeedbackList(500),
            await getLearningQueue('all'),
            unansweredQuestions
        );
    } catch (e) {
        console.error('[CRON] Gagal generate insight:', e.message);
    }
});

// ============================================================
// MIDDLEWARE
// ============================================================
app.use((req, res, next) => {
    const blocked = ['.env', 'keys.json', 'config.json', 'package.json', 'package-lock.json'];
    const p = req.path.toLowerCase();
    if (blocked.some(f => p.includes(f))) return res.status(404).end();
    if (p.startsWith('/knowledge/') || p.startsWith('/memory/') || p.startsWith('/data/') ||
        p.startsWith('/tmp/') || p.startsWith('/node_modules/')) {
        return res.status(404).end();
    }
    next();
});

app.use(cors({ origin: true, credentials: true }));
app.use(express.json({ limit: '5mb' }));
app.use(cookieParser());

app.use((req, res, next) => {
    if (req.path === '/sw.js' || req.path === '/admin/sw-admin.js') {
        res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
        res.setHeader('Pragma', 'no-cache');
        res.setHeader('Expires', '0');
    }
    next();
});

app.use('/api/', rateLimit({
    windowMs: 15 * 60 * 1000, max: 500,
    standardHeaders: true, legacyHeaders: false
}));

const chatLimiter = rateLimit({
    windowMs: 60 * 1000,
    max: (CONFIG && CONFIG.rateLimitPerSession) ? CONFIG.rateLimitPerSession : 20,
    keyGenerator: (req, res) => {
        if (req.body?.sessionId) return 'sess_' + req.body.sessionId;
        return ipKeyGenerator(req);
    },
    standardHeaders: true, legacyHeaders: false
});
app.use('/api/chat', chatLimiter);

app.use('/api/admin/login', rateLimit({
    windowMs: 15 * 60 * 1000, max: 10, skipSuccessfulRequests: true
}));

app.get('/lib/cetak-laporan.js', (req, res) => {
    res.sendFile(path.join(__dirname, 'lib', 'cetak-laporan.js'));
});

app.use((req, res, next) => {
    const blocked = ['.env', 'keys.json', 'config.json', 'package.json', 'package-lock.json'];
    const p = req.path.toLowerCase();
    if (blocked.some(f => p.includes(f))) return res.status(404).end();
    if (p.startsWith('/knowledge/') || p.startsWith('/memory/') || p.startsWith('/data/') ||
        p.startsWith('/tmp/') || p.startsWith('/node_modules/')) {
        return res.status(404).end();
    }
    next();
});
// ============================================================
// STATIC FILES
// ============================================================
app.use('/admin', express.static(path.join(__dirname, 'admin-public'), {
    dotfiles: 'deny',
    index: 'index.html',
    setHeaders: (res, filePath) => {
        if (filePath.endsWith('sw-admin.js')) {
            res.setHeader('Service-Worker-Allowed', '/admin/');
        }
        if (filePath.endsWith('manifest-admin.json')) {
            res.setHeader('Content-Type', 'application/manifest+json');
        }
    }
}));

app.use(express.static(path.join(__dirname, 'public'), {
    dotfiles: 'deny',
    index: 'index.html',
    setHeaders: (res, filePath) => {
        if (filePath.endsWith('sw.js')) {
            res.setHeader('Service-Worker-Allowed', '/');
        }
        if (filePath.endsWith('manifest.json')) {
            res.setHeader('Content-Type', 'application/manifest+json');
        }
    }
}));

app.get('/admin/{*splat}', (req, res) => {
    res.sendFile(path.join(__dirname, 'admin-public', 'index.html'));
});

// ============================================================
// AUTH
// ============================================================
function authAdmin(req, res, next) {
    const token = req.cookies?.admin_token ||
                  (req.headers['authorization'] || '').replace('Bearer ', '');
    if (!token) return res.status(401).json({ error: 'Unauthorized' });
    try {
        req.admin = jwt.verify(token, JWT_SECRET);
        next();
    } catch {
        res.status(401).json({ error: 'Token tidak valid' });
    }
}

// ============================================================
// PUBLIC CONFIG
// ============================================================
app.get('/api/config/public', (req, res) => {
    const applyToWarga = CONFIG.themeApplyToWarga === true;
    res.json({
        aiName: CONFIG.aiName,
        tagline: CONFIG.tagline,
        logoUrl: CONFIG.logoUrl,
        logoSize: CONFIG.logoSize,
        theme: applyToWarga ? CONFIG.theme : null,
        themeApplyToWarga: applyToWarga,
        darkMode: applyToWarga ? (CONFIG.darkMode || 'light') : 'light',
        welcomeMessage: CONFIG.welcomeMessage,
        quickButtons: CONFIG.quickButtons,
        surveyLink: CONFIG.surveyLink || '',
        surveyEnabled: CONFIG.surveyEnabled !== false,
        surveyIdleMinutes: CONFIG.surveyIdleMinutes || 3
    });
});

app.get('/api/admin/theme', authAdmin, (req, res) => {
    res.json({
        theme: CONFIG.theme,
        themeApplyToWarga: CONFIG.themeApplyToWarga === true,
        darkMode: CONFIG.darkMode || 'light'
    });
});

app.get('/api/admin/check', (req, res) => {
    const token = req.cookies?.admin_token ||
                  (req.headers['authorization'] || '').replace('Bearer ', '');
    if (!token) return res.json({ authenticated: false });
    try {
        const user = jwt.verify(token, JWT_SECRET);
        return res.json({ authenticated: true, username: user.username, token });
    } catch {
        return res.json({ authenticated: false });
    }
});

// ============================================================
// SESSIONS (PERCAKAPAN) — TAMBAHKAN DI SINI
// ============================================================
app.get('/api/admin/sessions', authAdmin, async (req, res) => {
    try {
        const { rows } = await pool.query(
            `SELECT id, created_at, last_activity, message_count 
             FROM sessions 
             ORDER BY last_activity DESC 
             LIMIT 50`
        );
        
        const sessionsWithPreview = await Promise.all(rows.map(async (s) => {
            const { rows: msgs } = await pool.query(
                `SELECT role, text FROM messages WHERE session_id = $1 ORDER BY ts DESC LIMIT 3`,
                [s.id]
            );
            return {
                id: s.id,
                createdAt: parseInt(s.created_at),
                lastActivity: parseInt(s.last_activity),
                messageCount: s.message_count || 0,
                preview: msgs.reverse()
            };
        }));

        res.json({ total: sessionsWithPreview.length, sessions: sessionsWithPreview });
    } catch (e) {
        console.error('[SESSIONS] Error:', e.message);
        res.status(500).json({ error: e.message });
    }
});

app.get('/admin', (req, res) => {
    res.redirect(301, '/admin/');
});

app.get('/api/health', (req, res) => {
    const graphStats = brain.getStats();
    const ragStats = hybridRAG.getStats();
    res.json({
        status: 'ok',
        uptime: process.uptime(),
        providers: PROVIDERS_CONFIG.map(p => ({
            name: p.name,
            roles: p.roles || ['chat'],
            models: p.models.length,
            enabled: p.enabled
        })),
        knowledgeChunks: knowledgeChunks.length,
        topics: availableTopics.length,
        memory: memoryItems.length,
        sessions: Object.keys(sessions).length,
        unanswered: unansweredQuestions.filter(u => !u.resolved).length,
        graph: {
            nodes: graphStats.nodes,
            edges: graphStats.edges,
            lastSaveAt: graphStats.lastSaveAt
        },
        rag: {
            bm25Docs: ragStats.bm25Docs,
            embeddingVecs: ragStats.embedding?.indexedChunks || 0,
            cacheSize: ragStats.cache?.size || 0,
            cacheHitRate: ragStats.cache?.hitRate || '0%',
            rewrites: ragStats.rewrites || 0,
            totalQueries: ragStats.totalQueries || 0
        },
        roles: getRoleStats(PROVIDERS_CONFIG, PROVIDERS)
    });
});

// ============================================================
// DASHBOARD STATS
// ============================================================
app.get('/api/admin/dashboard/stats', authAdmin, async (req, res) => {
    const period = req.query.period || '7d';
    const periodDaysMap = { '1d': 1, '7d': 7, '30d': 30, '90d': 90, '1y': 365 };
    const periodDays = periodDaysMap[period] || 7;

    const activeProviders = PROVIDERS_CONFIG.filter(p => p.enabled !== false).length;
    const totalSessions = Object.keys(sessions).length;
    const totalMessages = Object.values(sessions).reduce((sum, s) => sum + s.messages.length, 0);
    const unreadNotif = notifications.filter(n => !n.is_read).length;
    const pendingUnanswered = unansweredQuestions.filter(u => !u.resolved).length;
    const feedbackStats = await getStats();
    const queueStats = await getQueueStats();
    const feedbackList = await getFeedbackList(500);
    const learningQueue = await getLearningQueue('all');

    const topicMap = {};

    memoryItems.forEach(m => {
        const q = (m.title || m.question || '').trim();
        if (!q) return;
        const key = q.toLowerCase();
        if (topicMap[key]) {
            topicMap[key].count += (m.hit || 1);
        } else {
            topicMap[key] = { title: q, count: (m.hit || 1), source: 'memory' };
        }
    });

    feedbackList.forEach(f => {
        const q = (f.question || '').trim();
        if (!q) return;
        const key = q.toLowerCase();
        if (topicMap[key]) {
            topicMap[key].count += 1;
        } else {
            topicMap[key] = { title: q, count: 1, source: 'feedback' };
        }
    });

    const topTopics = Object.values(topicMap)
        .sort((a, b) => b.count - a.count)
        .slice(0, 10);

    const categories = calculateCategories(unansweredQuestions, feedbackList);

    const analyticsDaily = feedbackStats.dailyStats || {};
    const hasAnalyticsData = Object.keys(analyticsDaily).length > 0;

    let dailyStats;
    if (hasAnalyticsData) {
        dailyStats = calculateDailyActivityFromAnalytics(analyticsDaily, periodDays);
        console.log('[DASHBOARD] Daily activity dari analytics.dailyStats');
    } else {
        dailyStats = calculateDailyActivity(unansweredQuestions, feedbackList, periodDays);
        console.log('[DASHBOARD] Daily activity dari pertanyaan warga (fallback)');
    }

    res.json({
        aiName: CONFIG.aiName,
        uptime: process.uptime(),
        period: period,
        periodDays: periodDays,
        providers: {
            total: PROVIDERS_CONFIG.length,
            active: activeProviders,
            inactive: PROVIDERS_CONFIG.length - activeProviders,
            list: PROVIDERS_CONFIG.map(p => ({
                name: p.displayName || PROVIDERS[p.name]?.name || p.name,
                enabled: p.enabled !== false,
                roles: p.roles || ['chat'],
                models: p.models.length
            }))
        },
        knowledge: {
            chunks: knowledgeChunks.length,
            topics: availableTopics.length,
            files: fs.existsSync(PATHS.knowledge)
                ? fs.readdirSync(PATHS.knowledge).filter(f => /\.(md|txt)$/i.test(f)).length
                : 0
        },
        memory: {
            total: memoryItems.length,
            totalHits: memoryItems.reduce((sum, m) => sum + (m.hit || 0), 0)
        },
        sessions: {
            total: totalSessions,
            messages: totalMessages,
            daily: dailyStats
        },
        notifications: {
            total: notifications.length,
            unread: unreadNotif
        },
        unanswered: {
            total: unansweredQuestions.length,
            pending: pendingUnanswered,
            resolved: unansweredQuestions.length - pendingUnanswered
        },
        feedback: feedbackStats.feedback,
        analytics: feedbackStats.analytics,
        learning: queueStats,
        graph: brain.getStats(),
        rag: hybridRAG.getStats(),
        roles: getRoleStats(PROVIDERS_CONFIG, PROVIDERS),
        topTopics,
        categories
    });
});

// ============================================================
// LAPORAN / REPORT
// ============================================================
app.get('/api/admin/report/summary', authAdmin, async (req, res) => {
    try {
        const { from, to } = req.query;

        const now = new Date();

        const parseLocalDate = (str, isEnd = false) => {
            if (!str) return null;
            const [y, m, d] = str.split('-').map(Number);
            if (!y || !m || !d) return null;
            return isEnd
                ? new Date(y, m - 1, d, 23, 59, 59, 999)
                : new Date(y, m - 1, d, 0, 0, 0, 0);
        };

        const defaultFrom = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
        const startDate = parseLocalDate(from, false)
            || new Date(defaultFrom.getFullYear(), defaultFrom.getMonth(), defaultFrom.getDate(), 0, 0, 0, 0);
        const endDate = parseLocalDate(to, true)
            || new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59, 999);

        const startMs = startDate.getTime();
        const endMs = endDate.getTime();

        const inRange = (ts) => {
            const t = typeof ts === 'number' ? ts : new Date(ts).getTime();
            return t >= startMs && t <= endMs;
        };

        const sessionsInRange = Object.values(sessions).filter(s => inRange(s.lastActivity));
        const totalMessagesInRange = sessionsInRange.reduce((sum, s) => sum + s.messages.length, 0);

        const feedbackList = (await getFeedbackList(2000)).filter(f => inRange(f.timestamp));
        const goodFeedback = feedbackList.filter(f => f.rating === 'good').length;
        const badFeedback = feedbackList.filter(f => f.rating === 'bad').length;

        const unansweredInRange = unansweredQuestions.filter(u => inRange(u.lastAsked));

        const rangeDays = Math.ceil((endMs - startMs) / 86400000) + 1;

        const analyticsDailyInRange = {};
        const feedbackStats = await getStats();
        const allDailyStats = feedbackStats.dailyStats || {};
        const toLocalKey = (d) => {
            const y = d.getFullYear();
            const m = String(d.getMonth() + 1).padStart(2, '0');
            const dd = String(d.getDate()).padStart(2, '0');
            return `${y}-${m}-${dd}`;
        };
        const startKey = toLocalKey(startDate);
        const endKey = toLocalKey(endDate);

        for (const [dateKey, dayData] of Object.entries(allDailyStats)) {
            if (dateKey >= startKey && dateKey <= endKey) {
                analyticsDailyInRange[dateKey] = dayData;
            }
        }

        const daily = calculateDailyActivityFromAnalytics(analyticsDailyInRange, rangeDays)
            .filter(d => d.date >= startKey && d.date <= endKey);

        let totalSessionsInRange = daily.reduce((sum, d) => sum + (d.sessions || 0), 0);
        const totalMessagesFromDaily = daily.reduce((sum, d) => sum + (d.messages || d.questions || 0), 0);
        
        if (totalSessionsInRange === 0 && totalMessagesFromDaily > 0) {
            totalSessionsInRange = daily.filter(d => (d.messages || d.questions) > 0).length;
        }

        const topicMap = {};
        memoryItems.forEach(m => {
            const q = (m.title || m.question || '').trim();
            if (!q) return;
            const key = q.toLowerCase();
            if (topicMap[key]) topicMap[key].count += (m.hit || 1);
            else topicMap[key] = { title: q, count: (m.hit || 1), source: 'memory' };
        });
        feedbackList.forEach(f => {
            const q = (f.question || '').trim();
            if (!q) return;
            const key = q.toLowerCase();
            if (topicMap[key]) topicMap[key].count += 1;
            else topicMap[key] = { title: q, count: 1, source: 'feedback' };
        });
        const topTopics = Object.values(topicMap)
            .sort((a, b) => b.count - a.count)
            .slice(0, 20);

        const unansweredForTopics = unansweredQuestions.filter(u => inRange(u.lastAsked));
        const categories = calculateCategories(unansweredForTopics, feedbackList);

        const providerDetails = PROVIDERS_CONFIG.map((p, i) => ({
            index: i + 1,
            name: p.displayName || PROVIDERS[p.name]?.name || p.name,
            enabled: p.enabled !== false,
            roles: p.roles || ['chat'],
            models: p.models || [],
            masked: p.apiKey ? p.apiKey.slice(0, 8) + '...' + p.apiKey.slice(-6) : ''
        }));

        const topMemory = [...memoryItems]
            .sort((a, b) => (b.hit || 0) - (a.hit || 0))
            .slice(0, 20)
            .map(m => ({
                question: m.question,
                answer: (m.answer || '').slice(0, 200),
                hit: m.hit || 0,
                timestamp: m.timestamp
            }));

        const knowledgeFiles = fs.existsSync(PATHS.knowledge)
            ? fs.readdirSync(PATHS.knowledge)
                .filter(f => /\.(md|txt)$/i.test(f))
                .map(f => {
                    const s = fs.statSync(path.join(PATHS.knowledge, f));
                    return { name: f, size: s.size };
                })
            : [];

        res.json({
            period: {
                from: startDate.toISOString(),
                to: endDate.toISOString(),
                days: Math.ceil((endMs - startMs) / 86400000)
            },
            sessions: {
                total: totalSessionsInRange,
                messages: totalMessagesFromDaily,
                avgMessagesPerSession: totalSessionsInRange > 0
                    ? (totalMessagesFromDaily / totalSessionsInRange).toFixed(1)
                    : 0
            },
            feedback: {
                total: feedbackList.length,
                good: goodFeedback,
                bad: badFeedback,
                satisfactionRate: feedbackList.length > 0
                    ? Math.round((goodFeedback / feedbackList.length) * 100)
                    : 0,
                items: feedbackList.slice(0, 100).map(f => ({
                    question: f.question,
                    answer: (f.answer || '').slice(0, 150),
                    rating: f.rating,
                    timestamp: f.timestamp,
                    provider: f.provider || '',
                    model: f.model || ''
                }))
            },
            analytics: {
                totalChats: feedbackStats.analytics.totalChats || 0,
                totalAnswers: feedbackStats.analytics.totalAnswers || 0,
                totalRefusals: feedbackStats.analytics.totalRefusals || 0,
                totalMemoryHits: feedbackStats.analytics.totalMemoryHits || 0,
                totalRagHits: feedbackStats.analytics.totalRagHits || 0,
                totalOutOfScope: feedbackStats.analytics.totalOutOfScope || 0,
                accuracyRate: feedbackStats.analytics.accuracyRate || 0
            },
            unanswered: {
                total: unansweredInRange.length,
                pending: unansweredInRange.filter(u => !u.resolved).length,
                resolved: unansweredInRange.filter(u => u.resolved).length,
                items: unansweredInRange.slice(0, 100).map(u => ({
                    question: u.question,
                    count: u.count || 1,
                    lastAsked: u.lastAsked,
                    firstAsked: u.firstAsked,
                    resolved: u.resolved
                }))
            },
            knowledge: {
                chunks: knowledgeChunks.length,
                topics: availableTopics.length,
                files: knowledgeFiles
            },
            memory: {
                total: memoryItems.length,
                totalHits: memoryItems.reduce((sum, m) => sum + (m.hit || 0), 0),
                topMemory
            },
            graph: brain.getStats(),
            providers: {
                total: PROVIDERS_CONFIG.length,
                active: PROVIDERS_CONFIG.filter(p => p.enabled !== false).length,
                list: providerDetails
            },
            topTopics,
            categories,
            daily,
            generatedAt: new Date().toISOString(),
            aiName: CONFIG.aiName
        });
    } catch (err) {
        console.error('[REPORT] Error:', err.message);
        res.status(500).json({ error: err.message });
    }
});

app.get('/api/admin/report/sessions', authAdmin, (req, res) => {
    try {
        const { from, to, limit = 100 } = req.query;
        const now = new Date();
        const startDate = from ? new Date(from) : new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
        const endDate = to ? new Date(to) : now;
        endDate.setHours(23, 59, 59, 999);

        const startMs = startDate.getTime();
        const endMs = endDate.getTime();

        const list = Object.values(sessions)
            .filter(s => s.lastActivity >= startMs && s.lastActivity <= endMs)
            .sort((a, b) => b.lastActivity - a.lastActivity)
            .slice(0, parseInt(limit))
            .map(s => ({
                id: s.id,
                createdAt: s.createdAt,
                lastActivity: s.lastActivity,
                messageCount: s.messages.length,
                preview: s.messages.slice(0, 3).map(m => ({
                    role: m.role,
                    text: m.text.slice(0, 100)
                }))
            }));

        res.json({
            total: list.length,
            sessions: list
        });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.get('/api/admin/report/unanswered', authAdmin, (req, res) => {
    try {
        const { from, to } = req.query;
        const now = new Date();
        const startDate = from ? new Date(from) : new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
        const endDate = to ? new Date(to) : now;
        endDate.setHours(23, 59, 59, 999);

        const startMs = startDate.getTime();
        const endMs = endDate.getTime();

        const list = unansweredQuestions
            .filter(u => {
                const t = new Date(u.lastAsked).getTime();
                return t >= startMs && t <= endMs;
            })
            .sort((a, b) => new Date(b.lastAsked) - new Date(a.lastAsked));

        res.json({
            total: list.length,
            pending: list.filter(u => !u.resolved).length,
            items: list
        });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.get('/api/admin/report/feedback', authAdmin, (req, res) => {
    try {
        const { from, to, rating } = req.query;
        const now = new Date();
        const startDate = from ? new Date(from) : new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
        const endDate = to ? new Date(to) : now;
        endDate.setHours(23, 59, 59, 999);

        const startMs = startDate.getTime();
        const endMs = endDate.getTime();

        let list = getFeedbackList(2000).filter(f => {
            const t = new Date(f.timestamp).getTime();
            return t >= startMs && t <= endMs;
        });

        if (rating && ['good', 'bad'].includes(rating)) {
            list = list.filter(f => f.rating === rating);
        }

        res.json({
            total: list.length,
            items: list
        });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.get('/api/admin/report/export', authAdmin, (req, res) => {
    try {
        const { type = 'sessions', from, to } = req.query;
        const now = new Date();
        const startDate = from ? new Date(from) : new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
        const endDate = to ? new Date(to) : now;
        endDate.setHours(23, 59, 59, 999);

        const startMs = startDate.getTime();
        const endMs = endDate.getTime();

        let csv = '';
        const filename = `laporan-${type}-${new Date().toISOString().slice(0, 10)}.csv`;

        if (type === 'sessions') {
            csv = 'Session ID,Waktu Mulai,Aktivitas Terakhir,Jumlah Pesan,Pesan Terakhir\n';
            const list = Object.values(sessions)
                .filter(s => s.lastActivity >= startMs && s.lastActivity <= endMs)
                .sort((a, b) => b.lastActivity - a.lastActivity);

            for (const s of list) {
                const last = s.messages.length > 0 ? s.messages[s.messages.length - 1].text : '';
                const cleanLast = last.replace(/"/g, '""').replace(/\n/g, ' ').slice(0, 200);
                csv += `"${s.id}","${new Date(s.createdAt).toISOString()}","${new Date(s.lastActivity).toISOString()}","${s.messages.length}","${cleanLast}"\n`;
            }
        } else if (type === 'unanswered') {
            csv = 'ID,Pertanyaan,Jumlah Ditanya,Pertama Ditanya,Terakhir Ditanya,Status\n';
            const list = unansweredQuestions
                .filter(u => {
                    const t = new Date(u.lastAsked).getTime();
                    return t >= startMs && t <= endMs;
                });

            for (const u of list) {
                const q = (u.question || '').replace(/"/g, '""').replace(/\n/g, ' ');
                csv += `"${u.id}","${q}","${u.count || 1}","${new Date(u.firstAsked).toISOString()}","${new Date(u.lastAsked).toISOString()}","${u.resolved ? 'Selesai' : 'Pending'}"\n`;
            }
        } else if (type === 'feedback') {
            csv = 'Waktu,Pertanyaan,Jawaban,Rating,Provider,Model,Sumber\n';
            const list = getFeedbackList(2000).filter(f => {
                const t = new Date(f.timestamp).getTime();
                return t >= startMs && t <= endMs;
            });

            for (const f of list) {
                const q = (f.question || '').replace(/"/g, '""').replace(/\n/g, ' ');
                const a = (f.answer || '').replace(/"/g, '""').replace(/\n/g, ' ').slice(0, 500);
                csv += `"${new Date(f.timestamp).toISOString()}","${q}","${a}","${f.rating}","${f.provider || ''}","${f.model || ''}","${f.source || ''}"\n`;
            }
        } else if (type === 'memory') {
            csv = 'Waktu,Pertanyaan,Jawaban,Hit,Variasi,Keywords\n';
            for (const m of memoryItems) {
                const q = (m.question || '').replace(/"/g, '""').replace(/\n/g, ' ');
                const a = (m.answer || '').replace(/"/g, '""').replace(/\n/g, ' ').slice(0, 500);
                const v = (m.variants || []).join('; ').replace(/"/g, '""');
                const k = (m.keywords || []).join('; ').replace(/"/g, '""');
                csv += `"${m.timestamp}","${q}","${a}","${m.hit || 0}","${v}","${k}"\n`;
            }
        } else if (type === 'providers') {
            csv = 'No,Nama,Status,Roles,Models,Masked Key\n';
            PROVIDERS_CONFIG.forEach((p, i) => {
                const masked = p.apiKey ? p.apiKey.slice(0, 8) + '...' + p.apiKey.slice(-6) : '';
                csv += `"${i + 1}","${p.displayName || p.name}","${p.enabled !== false ? 'Aktif' : 'Off'}","${(p.roles || ['chat']).join(', ')}","${(p.models || []).join('; ')}","${masked}"\n`;
            });
        } else if (type === 'knowledge') {
            csv = 'Sumber,Judul Chunk,Panjang Teks\n';
            for (const c of knowledgeChunks) {
                const source = (c.source || '').replace(/"/g, '""');
                const preview = (c.text || '').replace(/"/g, '""').replace(/\n/g, ' ').slice(0, 200);
                csv += `"${source}","${preview}","${(c.text || '').length}"\n`;
            }
        }

        res.setHeader('Content-Type', 'text/csv; charset=utf-8');
        res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
        res.send('\uFEFF' + csv);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// ============================================================
// LOGIN / LOGOUT
// ============================================================
app.post('/api/admin/login', async (req, res) => {
    const { username, password } = req.body;
    if (!username || !password) return res.status(400).json({ success: false, message: 'Input tidak valid' });

    try {
        const { rows } = await pool.query('SELECT * FROM admin WHERE username = $1', [username]);
        const admin = rows[0];

        if (!admin || !bcrypt.compareSync(password, admin.password_hash)) {
            console.warn(`[AUTH] Login gagal: ${username}`);
            return res.status(401).json({ success: false, message: 'Username atau password salah' });
        }

        await pool.query('UPDATE admin SET last_login = NOW() WHERE id_admin = $1', [admin.id_admin]);

        const token = jwt.sign({ username: admin.username, role: 'admin' }, JWT_SECRET, { expiresIn: '30d' });
        
        res.cookie('admin_token', token, {
            httpOnly: true,
            secure: process.env.NODE_ENV === 'production',
            sameSite: 'lax',
            maxAge: 30 * 24 * 60 * 60 * 1000
        });
        
        console.log(`[AUTH] Login sukses: ${username}`);
        res.json({ success: true, token });
    } catch (err) {
        console.error('[AUTH] Error:', err.message);
        res.status(500).json({ success: false, message: 'Terjadi kesalahan server' });
    }
});

app.post('/api/admin/logout', authAdmin, (req, res) => {
    res.clearCookie('admin_token');
    res.json({ success: true });
});

// ============================================================
// ADMIN CONFIG
// ============================================================
app.get('/api/admin/config', authAdmin, async (req, res) => {
    try {
        const queueStats = await getQueueStats();
        res.json({
            ...CONFIG,
            providers: PROVIDERS_CONFIG.map((p, i) => ({
                index: i,
                name: p.name,
                displayName: p.displayName || PROVIDERS[p.name]?.name || p.name,
                roles: p.roles || ['chat'],
                models: p.models,
                embeddingModels: p.embeddingModels || PROVIDERS[p.name]?.embeddingModels || [],
                masked: p.apiKey ? p.apiKey.slice(0, 8) + '...' + p.apiKey.slice(-6) : '',
                enabled: p.enabled !== false,
                isCustom: !!p.customEndpoint,
                customEndpoint: p.customEndpoint || null
            })),
            knowledgeFiles: fs.existsSync(PATHS.knowledge)
                ? fs.readdirSync(PATHS.knowledge).filter(f => /\.(md|txt)$/i.test(f)).map(f => {
                    const s = fs.statSync(path.join(PATHS.knowledge, f));
                    return { name: f, size: s.size, modified: s.mtime };
                })
                : [],
            knowledgeChunks: knowledgeChunks.length,
            memoryCount: memoryItems.length,
            sessionCount: Object.keys(sessions).length,
            unreadNotifications: notifications.filter(n => !n.is_read).length,
            pendingUnanswered: unansweredQuestions.filter(u => !u.resolved).length,
            pendingLearning: queueStats.pending || 0,
            graph: brain.getStats(),
            rag: hybridRAG.getStats(),
            roles: getRoleStats(PROVIDERS_CONFIG, PROVIDERS)
        });
    } catch (e) {
        console.error('[ADMIN-CONFIG] Error:', e.message);
        res.status(500).json({ error: e.message });
    }
});

app.post('/api/admin/config', authAdmin, (req, res) => {
    try {
        const allowed = ['aiName','tagline','logoUrl','logoSize','theme','welcomeMessage',
                        'systemInstruction','quickButtons','memoryEnabled',
                        'memoryMinScore','memorySaveThreshold',
                        'conversationHistoryEnabled','conversationHistorySize',
                        'rateLimitPerSession','contactInfo','strictMode',
                        'surveyLink','surveyEnabled','surveyIdleMinutes',
                        'themeApplyToWarga', 'darkMode'];
        for (const k of allowed) {
            if (req.body[k] !== undefined) {
                if (k === 'theme' && typeof req.body[k] === 'object') {
                    CONFIG.theme = { ...CONFIG.theme, ...req.body[k] };
                } else {
                    CONFIG[k] = req.body[k];
                }
            }
        }
        saveConfig();
        res.json({ success: true });
    } catch (e) {
        res.status(500).json({ success: false, message: e.message });
    }
});

// ============================================================
// GRAPH ENDPOINTS
// ============================================================
app.get('/api/admin/graph/stats', authAdmin, (req, res) => {
    res.json(brain.getStats());
});

app.post('/api/admin/graph/save', authAdmin, (req, res) => {
    const ok = brain.save();
    res.json({ success: ok, stats: brain.getStats() });
});

app.post('/api/admin/graph/rebuild', authAdmin, (req, res) => {
    try {
        console.log('[GRAPH] Rebuild dipicu oleh admin...');
        const Graph = brain.graph.constructor;
        brain.graph = new Graph({ multi: false, type: 'undirected' });
        brain.dirty = true;
        loadKnowledge();
        const stats = brain.getStats();
        notifAdd('info', 'Graph Rebuilt',
            `Graph dibangun ulang: ${stats.nodes} nodes, ${stats.edges} edges`, 'info');
        res.json({ success: true, stats });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

app.get('/api/admin/graph/query', authAdmin, (req, res) => {
    const q = req.query.q || '';
    if (!q) return res.json({ error: 'Query kosong' });
    const result = brain.queryContext(q, { maxDepth: 1, maxNodes: 20 });
    res.json(result);
});

app.get('/api/admin/graph/visualize', authAdmin, (req, res) => {
    try {
        const limit = parseInt(req.query.limit) || 300;
        const minDegree = parseInt(req.query.minDegree) || 1;

        const g = brain.graph;
        if (!g || g.order === 0) {
            return res.json({ nodes: [], edges: [], stats: { total: 0, shown: 0 } });
        }

        const nodeList = [];
        g.forEachNode((node, attrs) => {
            const deg = g.degree(node);
            if (deg >= minDegree) {
                nodeList.push({
                    id: node,
                    label: attrs.label || node,
                    degree: deg,
                    sources: attrs.sources ? [...attrs.sources] : []
                });
            }
        });

        nodeList.sort((a, b) => b.degree - a.degree);
        const topNodes = nodeList.slice(0, limit);
        const topNodeIds = new Set(topNodes.map(n => n.id));

        const maxDeg = topNodes.length > 0 ? topNodes[0].degree : 1;
        const nodes = topNodes.map(n => {
            const ratio = n.degree / maxDeg;
            const size = 10 + Math.min(40, n.degree * 2);
            const r = Math.round(30 + ratio * 200);
            const g2 = Math.round(100 - ratio * 60);
            const b = Math.round(200 - ratio * 150);
            const color = `rgb(${r}, ${g2}, ${b})`;

            return {
                id: n.id,
                label: n.label,
                value: n.degree,
                title: `"${n.label}"\nDegree: ${n.degree}\nSumber: ${n.sources.slice(0, 3).join(', ')}${n.sources.length > 3 ? '...' : ''}`,
                color: {
                    background: color,
                    border: '#0d47a1',
                    highlight: { background: '#ff6b6b', border: '#dc3545' }
                },
                size: size,
                font: { size: 12, face: 'Arial' },
                shape: 'dot'
            };
        });

        const edges = [];
        const seenEdges = new Set();
        g.forEachEdge((edge, attrs, source, target) => {
            if (!topNodeIds.has(source) || !topNodeIds.has(target)) return;
            const key = source < target ? `${source}|${target}` : `${target}|${source}`;
            if (seenEdges.has(key)) return;
            seenEdges.add(key);

            const weight = attrs.weight || 1;
            const label = attrs.label || '';
            edges.push({
                from: source,
                to: target,
                value: weight,
                width: Math.min(5, 1 + Math.log2(weight + 1)),
                label: label ? label.slice(0, 20) : undefined,
                title: label ? `Relasi: ${label} (bobot: ${weight})` : `Bobot: ${weight}`
            });
        });

        res.json({
            nodes,
            edges,
            stats: {
                totalNodes: nodeList.length,
                totalEdges: edges.length,
                shown: topNodes.length,
                maxDegree: maxDeg,
                minDegree
            }
        });
    } catch (err) {
        console.error('[GRAPH-VIZ] Error:', err);
        res.status(500).json({ error: err.message });
    }
});

app.get('/api/admin/graph/node/:id', authAdmin, (req, res) => {
    try {
        const nodeId = decodeURIComponent(req.params.id);
        const g = brain.graph;

        if (!g.hasNode(nodeId)) {
            return res.json({ found: false, node: null, neighbors: [] });
        }

        const attrs = g.getNodeAttributes(nodeId);
        const neighborIds = g.neighbors(nodeId);
        const neighbors = neighborIds.map(nid => ({
            id: nid,
            label: g.getNodeAttributes(nid).label || nid,
            weight: g.hasEdge(nodeId, nid) ? (g.getEdgeAttribute(nodeId, nid, 'weight') || 1) : 1
        })).sort((a, b) => b.weight - a.weight);

        res.json({
            found: true,
            node: {
                id: nodeId,
                label: attrs.label || nodeId,
                degree: neighborIds.length,
                sources: attrs.sources ? [...attrs.sources] : [],
                createdAt: attrs.createdAt
            },
            neighbors: neighbors.slice(0, 50)
        });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// ============================================================
// GRAPH ENRICH
// ============================================================
let enrichInProgress = false;
let enrichProgress = { done: 0, total: 0, startedAt: null };

app.get('/api/admin/graph/enrich/status', authAdmin, (req, res) => {
    res.json({
        inProgress: enrichInProgress,
        progress: enrichProgress
    });
});

app.post('/api/admin/graph/enrich', authAdmin, async (req, res) => {
    if (enrichInProgress) {
        return res.json({ success: false, message: 'Enrich sedang berjalan. Tunggu selesai.' });
    }

    const maxChunks = parseInt(req.body.maxChunks) || 30;
    const concurrency = parseInt(req.body.concurrency) || 2;

    const enabledProviders = getProvidersByRole(PROVIDERS_CONFIG, PROVIDERS, 'enrichment');
    const enrichProviders = enabledProviders.length > 0
        ? enabledProviders
        : PROVIDERS_CONFIG.filter(p => p.enabled !== false && p.apiKey && String(p.apiKey).trim().length > 5);

    if (enrichProviders.length === 0) {
        return res.json({ success: false, message: 'Tidak ada provider enrichment aktif.' });
    }

    enrichInProgress = true;
    enrichProgress = { done: 0, total: 0, startedAt: new Date().toISOString() };

    res.json({ success: true, message: 'Enrich dimulai di background. Cek status via /api/admin/graph/enrich/status' });

    (async () => {
        try {
            const { batchEnrich } = await import('./lib/graph-enricher.js');

            const chunks = knowledgeChunks
                .filter(c => c.text.length >= 100)
                .sort((a, b) => b.text.length - a.text.length)
                .slice(0, maxChunks);

            enrichProgress.total = chunks.length;

            const llmCall = async ({ systemPrompt, conversation }) => {
                const result = await callWithFallback(enrichProviders, {
                    systemPrompt,
                    conversation,
                    fileData: null,
                    fileMimeType: null
                });
                return result.text;
            };

            const results = await batchEnrich(chunks, llmCall, {
                concurrency,
                onProgress: (done, total) => {
                    enrichProgress.done = done;
                    enrichProgress.total = total;
                    console.log(`[ENRICH] Progress: ${done}/${total}`);
                }
            });

            let totalTriples = 0;
            let totalEdges = 0;
            for (const r of results) {
                if (r.triples && r.triples.length > 0) {
                    const added = brain.addTriples(r.triples, `enrich:${r.source}`);
                    totalTriples += r.triples.length;
                    totalEdges += added.edges;
                }
            }

            brain.save();

            const stats = brain.getStats();
            notifAdd('info', 'Graph Enriched',
                `${totalTriples} triple dari ${chunks.length} chunk. Total: ${stats.nodes} nodes, ${stats.edges} edges`, 'info');

            console.log(`[ENRICH] Selesai! ${totalTriples} triple, +${totalEdges} edges. Total: ${stats.nodes} nodes, ${stats.edges} edges`);
        } catch (err) {
            console.error('[ENRICH] Error:', err.message);
            notifAdd('danger', 'Graph Enrich Gagal', err.message, 'danger');
        } finally {
            enrichInProgress = false;
        }
    })();
});

// ============================================================
// RAG ENDPOINTS
// ============================================================
app.get('/api/admin/rag/stats', authAdmin, (req, res) => {
    res.json(hybridRAG.getStats());
});

app.post('/api/admin/rag/rebuild', authAdmin, async (req, res) => {
    try {
        await buildRAGIndex();
        const stats = hybridRAG.getStats();
        notifAdd('info', 'RAG Rebuilt',
            `BM25: ${stats.bm25Docs} docs, Embedding: ${stats.embedding?.indexedChunks || 0} vecs`, 'info');
        res.json({ success: true, stats });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

// ============================================================
// PROVIDER ROLE ENDPOINTS
// ============================================================
app.post('/api/admin/providers/update-roles', authAdmin, async (req, res) => {
    try {
        const { index, roles } = req.body;
        if (index < 0 || index >= PROVIDERS_CONFIG.length) {
            return res.json({ success: false, message: 'Index tidak valid' });
        }

        const oldRoles = PROVIDERS_CONFIG[index].roles || ['chat'];
        const normalized = normalizeRoles(roles);
        
        if (USE_DB) {
            await updateProviderRoles(PROVIDERS_CONFIG[index].id, normalized);
            PROVIDERS_CONFIG = await loadProviders();
        } else {
            PROVIDERS_CONFIG[index].roles = normalized;
            await saveProviders();
        }

        const hadEmbed = oldRoles.includes('embedding');
        const hasEmbed = normalized.includes('embedding');

        if (hadEmbed !== hasEmbed) {
            setTimeout(() => {
                buildRAGIndex().catch(e => console.warn('[RAG] Rebuild gagal:', e.message));
            }, 500);
        }

        notifAdd('info', 'Role Provider Diperbarui',
            `Provider #${index + 1} -> [${normalized.join(', ')}]`, 'info');
        res.json({ success: true, roles: normalized });
    } catch (e) {
        res.status(500).json({ success: false, message: e.message });
    }
});

app.get('/api/admin/providers/roles-stats', authAdmin, (req, res) => {
    res.json(getRoleStats(PROVIDERS_CONFIG, PROVIDERS));
});

// ============================================================
// UNIFIED LEARNING
// ============================================================
app.post('/api/admin/unified/add-to-knowledge', authAdmin, async (req, res) => {
    try {
        const { id, question, answer, category, source } = req.body;

        if (!question || !answer) {
            return res.json({ success: false, message: 'Pertanyaan & jawaban wajib diisi' });
        }

        const enabledProviders = getProvidersByRole(PROVIDERS_CONFIG, PROVIDERS, 'enrichment');
        const enrichProviders = enabledProviders.length > 0
            ? enabledProviders
            : PROVIDERS_CONFIG.filter(p => p.enabled !== false && p.apiKey && String(p.apiKey).trim().length > 5);

        let llmCall = null;
        if (enrichProviders.length > 0) {
            llmCall = async ({ systemPrompt, conversation }) => {
                const result = await callWithFallback(enrichProviders, {
                    systemPrompt,
                    conversation,
                    fileData: null,
                    fileMimeType: null
                });
                return result.text;
            };
        }

        const result = await processAdminAnswer({
            question: {
                id,
                question,
                source: source || 'unanswered'
            },
            answer,
            category,
            knowledgeFile: PATHS.knowledgeFile,
            brain,
            loadKnowledge,
            resolveUnanswered: unansweredResolve,
            resolveLearning: resolveQuestion,
            notifAdd,
            llmCall
        });

        if (result.success) {
            res.json({
                success: true,
                message: 'Berhasil! Pengetahuan & Graph diperbarui.',
                steps: result.steps,
                chunks: knowledgeChunks.length
            });
        } else {
            res.json({
                success: false,
                message: 'Gagal: ' + result.errors.join('; '),
                steps: result.steps
            });
        }
    } catch (e) {
        console.error('[UNIFIED] Error:', e.message);
        res.status(500).json({ success: false, message: e.message });
    }
});

// ============================================================
// PROVIDERS CRUD
// ============================================================
app.post('/api/admin/providers/add', authAdmin, async (req, res) => {
    try {
        const { name, apiKey, models, embeddingModels, customEndpoint, displayName, roles } = req.body;
        if (!name || !apiKey) {
            return res.json({ success: false, message: 'Nama provider & API key wajib diisi' });
        }

        const isBuiltIn = !!PROVIDERS[name];

        if (!isBuiltIn && !customEndpoint) {
            return res.json({
                success: false,
                message: `Provider "${name}" tidak dikenal. Pilih provider terdaftar atau isi Custom Endpoint.`
            });
        }

        const normalizedRoles = normalizeRoles(roles || ['chat']);

        const newProvider = {
            name,
            apiKey: apiKey.trim(),
            roles: normalizedRoles,
            models: Array.isArray(models) && models.length > 0
                ? models
                : (PROVIDERS[name]?.models || []),
            enabled: true,
            addedAt: new Date().toISOString()
        };

        if (Array.isArray(embeddingModels) && embeddingModels.length > 0) {
            newProvider.embeddingModels = embeddingModels;
        } else if (PROVIDERS[name]?.embeddingModels) {
            newProvider.embeddingModels = PROVIDERS[name].embeddingModels;
        }

        if (!isBuiltIn) {
            newProvider.customEndpoint = customEndpoint;
            newProvider.displayName = displayName || name;
        }

        if (USE_DB) {
            await insertProvider(newProvider, encryptData);
            PROVIDERS_CONFIG = await loadProviders();
        } else {
            PROVIDERS_CONFIG.push(newProvider);
            await saveProviders();
        }

        notifAdd('info', 'Provider Ditambahkan',
            `${newProvider.displayName || PROVIDERS[name]?.name || name} [${normalizedRoles.join(', ')}]`, 'info');

        if (normalizedRoles.includes('embedding')) {
            setTimeout(() => buildRAGIndex().catch(() => {}), 500);
        }

        res.json({ success: true, total: PROVIDERS_CONFIG.length });
    } catch (e) {
        res.status(500).json({ success: false, message: e.message });
    }
});

app.post('/api/admin/providers/remove', authAdmin, async (req, res) => {
    const { index } = req.body;
    if (index < 0 || index >= PROVIDERS_CONFIG.length) {
        return res.json({ success: false, message: 'Index tidak valid' });
    }
    
    const removed = PROVIDERS_CONFIG[index];
    if (USE_DB) {
        await deleteProviderDB(removed.id);
        PROVIDERS_CONFIG = await loadProviders();
    } else {
        PROVIDERS_CONFIG.splice(index, 1);
        await saveProviders();
    }

    if ((removed.roles || []).includes('embedding')) {
        setTimeout(() => buildRAGIndex().catch(() => {}), 500);
    }

    res.json({ success: true, total: PROVIDERS_CONFIG.length });
});

app.post('/api/admin/providers/toggle', authAdmin, async (req, res) => {
    const { index } = req.body;
    if (index < 0 || index >= PROVIDERS_CONFIG.length) {
        return res.json({ success: false, message: 'Index tidak valid' });
    }
    
    let newStatus = false;
    if (USE_DB) {
        newStatus = await toggleProviderDB(PROVIDERS_CONFIG[index].id);
        PROVIDERS_CONFIG = await loadProviders();
    } else {
        PROVIDERS_CONFIG[index].enabled = !PROVIDERS_CONFIG[index].enabled;
        newStatus = PROVIDERS_CONFIG[index].enabled;
        await saveProviders();
    }
    
    const p = PROVIDERS_CONFIG.find(pr => pr.enabled === newStatus) || PROVIDERS_CONFIG[index];
    const state = newStatus ? 'AKTIF' : 'NONAKTIF';
    notifAdd('info', `Provider ${state}`, `${p.displayName || p.name} -> ${state}`, 'info');
    res.json({ success: true, enabled: newStatus });
});

app.post('/api/admin/providers/update-models', authAdmin, async (req, res) => {
    try {
        const { index, models, embeddingModels } = req.body;
        if (index < 0 || index >= PROVIDERS_CONFIG.length) {
            return res.json({ success: false, message: 'Index tidak valid' });
        }
        if (!Array.isArray(models) || models.length === 0) {
            return res.json({ success: false, message: 'Models harus array minimal 1' });
        }
        
        const cleanModels = models.map(m => String(m).trim()).filter(Boolean);
        const cleanEmbModels = Array.isArray(embeddingModels) && embeddingModels.length > 0 ? embeddingModels.map(m => String(m).trim()).filter(Boolean) : [];

        if (USE_DB) {
            await updateProviderModels(PROVIDERS_CONFIG[index].id, cleanModels, cleanEmbModels);
            PROVIDERS_CONFIG = await loadProviders();
        } else {
            PROVIDERS_CONFIG[index].models = cleanModels;
            if (cleanEmbModels.length > 0) PROVIDERS_CONFIG[index].embeddingModels = cleanEmbModels;
            await saveProviders();
        }

        if ((PROVIDERS_CONFIG[index].roles || []).includes('embedding')) {
            setTimeout(() => buildRAGIndex().catch(() => {}), 500);
        }

        res.json({
            success: true,
            models: PROVIDERS_CONFIG[index].models,
            embeddingModels: PROVIDERS_CONFIG[index].embeddingModels || []
        });
    } catch (e) {
        res.status(500).json({ success: false, message: e.message });
    }
});

app.post('/api/admin/providers/update-key', authAdmin, async (req, res) => {
    try {
        const { index, apiKey } = req.body;
        if (index < 0 || index >= PROVIDERS_CONFIG.length) {
            return res.json({ success: false, message: 'Index tidak valid' });
        }
        if (!apiKey || apiKey.trim().length < 5) {
            return res.json({ success: false, message: 'API key tidak valid' });
        }
        
        if (USE_DB) {
            await updateProviderKey(PROVIDERS_CONFIG[index].id, apiKey.trim(), encryptData);
            PROVIDERS_CONFIG = await loadProviders();
        } else {
            PROVIDERS_CONFIG[index].apiKey = apiKey.trim();
            await saveProviders();
        }
        
        notifAdd('info', 'API Key Diperbarui', `Provider #${index + 1} API key diupdate`, 'info');
        res.json({ success: true });
    } catch (e) {
        res.status(500).json({ success: false, message: e.message });
    }
});

app.post('/api/admin/providers/test', authAdmin, async (req, res) => {
    try {
        const { index, type } = req.body;
        if (index < 0 || index >= PROVIDERS_CONFIG.length) {
            return res.json({ success: false, message: 'Index tidak valid' });
        }
        const p = PROVIDERS_CONFIG[index];

        if (type === 'embedding') {
            try {
                const result = await callEmbeddingWithFallback([p], { text: 'test' });
                res.json({
                    success: true,
                    message: `Embedding OK (${result.vector.length} dim)`,
                    model: result.model
                });
            } catch (err) {
                res.json({ success: false, message: 'Embedding gagal: ' + err.message.slice(0, 150) });
            }
            return;
        }

        let callFn, baseUrl, models;
        if (p.customEndpoint) {
            callFn = callOpenAICompatible;
            baseUrl = p.customEndpoint;
            models = p.models;
        } else {
            const provider = PROVIDERS[p.name];
            if (!provider) return res.json({ success: false, message: 'Provider tidak dikenal' });
            callFn = provider.call;
            baseUrl = provider.baseUrl;
            models = p.models || provider.models;
        }

        const testConv = [{ role: 'user', text: 'Balas dengan: OK' }];
        const text = await callFn({
            apiKey: p.apiKey,
            model: models[0],
            baseUrl,
            systemPrompt: 'Balas singkat.',
            conversation: testConv
        });

        res.json({ success: true, message: `Aktif: "${text.slice(0, 50)}"`, model: models[0] });
    } catch (err) {
        const msg = String(err?.message || err);
        let advice = 'Gagal';
        if (msg.includes('401')) advice = 'API key tidak valid';
        else if (msg.includes('429')) advice = 'Kuota habis';
        else if (msg.includes('404')) advice = 'Model tidak tersedia';
        res.json({ success: false, message: advice, detail: msg.slice(0, 200) });
    }
});

// ============================================================
// FEEDBACK
// ============================================================
app.post('/api/feedback', async (req, res) => {
    try {
        const { question, answer, rating, sessionId, provider, model, source } = req.body;
        if (!question || !answer || !['good', 'bad'].includes(rating)) {
            return res.status(400).json({ error: 'Data tidak valid' });
        }
        await addFeedback(question, answer, rating, sessionId, { provider, model, source });
        res.json({ success: true });
    } catch (e) {
        res.status(500).json({ success: false, message: e.message });
    }
});

app.get('/api/admin/feedback/stats', authAdmin, async (req, res) => {
    const stats = await getStats();

    const days = parseInt(req.query.days) || 7;
    stats.dailyFeedback = await getDailyFeedbackStats(days);

    res.json(stats);
});

app.get('/api/admin/feedback/list', authAdmin, async (req, res) => {
    res.json({ items: await getFeedbackList(200) });
});

app.get('/api/admin/feedback/bad', authAdmin, async (req, res) => {
    res.json({ items: await getBadExamples(50) });
});

app.get('/api/admin/feedback/good', authAdmin, async (req, res) => {
    res.json({ items: await getGoodExamples(50) });
});

app.post('/api/admin/feedback/clear', authAdmin, async (req, res) => {
    const { analytics } = req.body || {};
    if (analytics) await clearAnalytics();
    else await clearFeedback();
    res.json({ success: true });
});

// ============================================================
// LEARNING
// ============================================================
app.get('/api/admin/learning/queue', authAdmin, async (req, res) => {
    const filter = req.query.filter || 'all';
    res.json({
        stats: await getQueueStats(),
        items: await getLearningQueue(filter)
    });
});

app.get('/api/admin/learning/stats', authAdmin, async (req, res) => {
    res.json(await getQueueStats());
});

app.post('/api/admin/learning/resolve', authAdmin, async (req, res) => {
    const { id } = req.body;
    if (await resolveQuestion(id)) res.json({ success: true });
    else res.json({ success: false, message: 'Tidak ditemukan' });
});

app.post('/api/admin/learning/delete', authAdmin, async (req, res) => {
    const { id } = req.body;
    if (await deleteQuestion(id)) res.json({ success: true });
    else res.json({ success: false, message: 'Tidak ditemukan' });
});

app.post('/api/admin/learning/clear-resolved', authAdmin, async (req, res) => {
    await clearLearningResolved();
    res.json({ success: true });
});

app.post('/api/admin/learning/clear-all', authAdmin, async (req, res) => {
    await clearLearningAll();
    res.json({ success: true });
});

// ============================================================
// SUMMARY
// ============================================================
app.get('/api/admin/summary/latest', authAdmin, (req, res) => {
    res.json(getLatestSummary() || {});
});

app.get('/api/admin/summary/list', authAdmin, (req, res) => {
    const limit = parseInt(req.query.limit) || 30;
    res.json({ items: getSummaries(limit) });
});

app.get('/api/admin/summary/knowledge', authAdmin, (req, res) => {
    res.json(generateKnowledgeSummary(knowledgeChunks));
});

app.post('/api/admin/summary/generate', authAdmin, async (req, res) => {
    try {
        const insight = await generateDailyInsight(
            await getFeedbackList(500),
            await getLearningQueue('all'),
            unansweredQuestions
        );
        res.json({ success: true, insight });
    } catch (e) {
        res.status(500).json({ success: false, message: e.message });
    }
});

// ============================================================
// UNANSWERED
// ============================================================
app.get('/api/admin/unanswered', authAdmin, (req, res) => {
    const filter = req.query.filter || 'all';
    let items = [...unansweredQuestions];
    if (filter === 'pending') items = items.filter(u => !u.resolved);
    else if (filter === 'resolved') items = items.filter(u => u.resolved);
    items.sort((a, b) => new Date(b.lastAsked) - new Date(a.lastAsked));

    res.json({
        total: unansweredQuestions.length,
        pending: unansweredQuestions.filter(u => !u.resolved).length,
        resolved: unansweredQuestions.filter(u => u.resolved).length,
        items
    });
});

app.post('/api/admin/unanswered/resolve', authAdmin, async (req, res) => {
    const { id } = req.body;
    const item = unansweredQuestions.find(u => u.id === id);
    if (!item) return res.json({ success: false, message: 'Tidak ditemukan' });
    
    item.resolved = true;
    item.resolvedAt = new Date().toISOString();
    
    try {
        await pool.query(
            `UPDATE unanswered_questions SET resolved = TRUE, resolved_at = $1 WHERE id = $2`,
            [item.resolvedAt, id]
        );
        res.json({ success: true });
    } catch (e) { res.json({ success: false, message: e.message }); }
});

app.post('/api/admin/unanswered/delete', authAdmin, async (req, res) => {
    const { id } = req.body;
    const idx = unansweredQuestions.findIndex(u => u.id === id);
    if (idx === -1) return res.json({ success: false, message: 'Tidak ditemukan' });
    
    unansweredQuestions.splice(idx, 1);
    
    try {
        await pool.query(`DELETE FROM unanswered_questions WHERE id = $1`, [id]);
        res.json({ success: true });
    } catch (e) { res.json({ success: false, message: e.message }); }
});

app.post('/api/admin/unanswered/clear', authAdmin, async (req, res) => {
    const { onlyResolved } = req.body || {};
    
    try {
        if (onlyResolved) {
            unansweredQuestions = unansweredQuestions.filter(u => !u.resolved);
            await pool.query(`DELETE FROM unanswered_questions WHERE resolved = TRUE`);
        } else {
            unansweredQuestions = [];
            await pool.query(`DELETE FROM unanswered_questions`);
        }
        res.json({ success: true, total: unansweredQuestions.length });
    } catch (e) { res.json({ success: false, message: e.message }); }
});

// ============================================================
// LOGO
// ============================================================
const logoUpload = multer({
    dest: PATHS.tmp,
    limits: { fileSize: 2 * 1024 * 1024, files: 1 },
    fileFilter: (req, file, cb) => {
        if (!/^image\/(png|jpe?g|gif|webp|svg\+xml)$/i.test(file.mimetype)) {
            return cb(new Error('Hanya gambar'));
        }
        cb(null, true);
    }
});

app.post('/api/admin/logo/upload', authAdmin, logoUpload.single('logo'), (req, res) => {
    try {
        if (!req.file) return res.json({ success: false, message: 'Tidak ada file' });
        const ext = path.extname(req.file.originalname).toLowerCase() || '.png';
        const allowed = ['.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg'];
        const finalExt = allowed.includes(ext) ? ext : '.png';

        if (fs.existsSync(PATHS.uploadsDir)) {
            fs.readdirSync(PATHS.uploadsDir).forEach(f => {
                if (f.startsWith('logo')) {
                    try { fs.unlinkSync(path.join(PATHS.uploadsDir, f)); } catch (_) {}
                }
            });
        }
        const fileName = `logo${finalExt}`;
        fs.renameSync(req.file.path, path.join(PATHS.uploadsDir, fileName));
        CONFIG.logoUrl = `/uploads/${fileName}?v=${Date.now()}`;
        saveConfig();
        notifAdd('info', 'Logo Diperbarui', 'Logo berhasil diupload', 'info');
        res.json({ success: true, logoUrl: CONFIG.logoUrl });
    } catch (e) {
        res.status(500).json({ success: false, message: e.message });
    }
});

app.post('/api/admin/logo/delete', authAdmin, (req, res) => {
    if (fs.existsSync(PATHS.uploadsDir)) {
        fs.readdirSync(PATHS.uploadsDir).forEach(f => {
            if (f.startsWith('logo')) {
                try { fs.unlinkSync(path.join(PATHS.uploadsDir, f)); } catch (_) {}
            }
        });
    }
    CONFIG.logoUrl = '';
    saveConfig();
    res.json({ success: true });
});

// ============================================================
// GANTI PASSWORD
// ============================================================
app.post('/api/admin/change-password', authAdmin, async (req, res) => {
    const { oldPassword, newPassword } = req.body;
    if (!oldPassword || !newPassword || newPassword.length < 8) {
        return res.json({ success: false, message: 'Password minimal 8 karakter' });
    }
    
    try {
        const username = req.admin.username;
        const { rows } = await pool.query('SELECT * FROM admin WHERE username = $1', [username]);
        const admin = rows[0];

        if (!admin || !bcrypt.compareSync(oldPassword, admin.password_hash)) {
            return res.json({ success: false, message: 'Password lama salah' });
        }

        const newHash = bcrypt.hashSync(newPassword, 10);
        await pool.query('UPDATE admin SET password_hash = $1 WHERE id_admin = $2', [newHash, admin.id_admin]);
        
        res.json({ success: true, message: 'Password berhasil diganti di database.' });
    } catch (e) {
        res.json({ success: false, message: 'Gagal ganti password: ' + e.message });
    }
});

// ============================================================
// NOTIFICATIONS
// ============================================================
app.get('/api/admin/notifications', authAdmin, (req, res) => {
    res.json({
        unread: notifications.filter(n => !n.is_read).length,
        total: notifications.length,
        items: notifications.slice().reverse().slice(0, 50)
    });
});

app.post('/api/admin/notifications/read', authAdmin, async (req, res) => {
    const { id } = req.body;
    try {
        if (id) {
            const n = notifications.find(x => x.id === id);
            if (n) n.is_read = true;
            await pool.query(`UPDATE notifications SET is_read = TRUE WHERE id = $1`, [id]);
        } else {
            notifications.forEach(n => n.is_read = true);
            await pool.query(`UPDATE notifications SET is_read = TRUE`);
        }
        res.json({ success: true });
    } catch (e) {
        res.json({ success: false, message: e.message });
    }
});

app.post('/api/admin/notifications/clear', authAdmin, async (req, res) => {
    try {
        notifications = [];
        await pool.query(`DELETE FROM notifications`);
        res.json({ success: true });
    } catch (e) {
        res.json({ success: false, message: e.message });
    }
});

// ============================================================
// KNOWLEDGE FILE
// ============================================================
const upload = multer({
    dest: PATHS.tmp,
    limits: { fileSize: 5 * 1024 * 1024, files: 1 },
    fileFilter: (req, file, cb) => {
        if (!/\.(md|txt)$/i.test(file.originalname)) return cb(new Error('Hanya .md / .txt'));
        cb(null, true);
    }
});

app.post('/api/admin/knowledge/upload', authAdmin, upload.single('file'), (req, res) => {
    try {
        if (!req.file) return res.json({ success: false, message: 'Tidak ada file' });
        const safeName = path.basename(req.file.originalname).replace(/[^\w\-. ]/g, '_');
        fs.renameSync(req.file.path, path.join(PATHS.knowledge, safeName));
        loadKnowledge();
        res.json({ success: true, message: `${safeName} diupload`, chunks: knowledgeChunks.length });
    } catch (e) {
        res.status(500).json({ success: false, message: e.message });
    }
});

app.get('/api/admin/knowledge/content', authAdmin, (req, res) => {
    try {
        const safe = path.basename(req.query.name || '');
        const filePath = path.join(PATHS.knowledge, safe);
        if (!fs.existsSync(filePath)) return res.status(404).json({ success: false, message: 'File tidak ditemukan' });
        
        const content = fs.readFileSync(filePath, 'utf-8');
        res.json({ success: true, content });
    } catch (e) {
        res.status(500).json({ success: false, message: e.message });
    }
});

app.post('/api/admin/knowledge/save', authAdmin, (req, res) => {
    try {
        const { name, content } = req.body;
        if (!name) return res.status(400).json({ success: false, message: 'Nama file tidak valid' });
        
        const safe = path.basename(name);
        const filePath = path.join(PATHS.knowledge, safe);
        
        fs.writeFileSync(filePath, content, 'utf-8');
        loadKnowledge();
        
        res.json({ success: true, message: 'File berhasil disimpan dan RAG diperbarui.', chunks: knowledgeChunks.length });
    } catch (e) {
        res.status(500).json({ success: false, message: e.message });
    }
});

app.post('/api/admin/knowledge/delete', authAdmin, (req, res) => {
    const safe = path.basename(req.body.name || '');
    const filePath = path.join(PATHS.knowledge, safe);
    if (!fs.existsSync(filePath)) return res.json({ success: false, message: 'Tidak ada' });
    fs.unlinkSync(filePath);
    loadKnowledge();
    res.json({ success: true, chunks: knowledgeChunks.length });
});

app.post('/api/admin/knowledge/reload', authAdmin, (req, res) => {
    loadKnowledge();
    res.json({ success: true, chunks: knowledgeChunks.length });
});

// ============================================================
// API CHAT
// ============================================================
app.post('/api/chat', chatLimiter, async (req, res) => {
    try {
        const { message, sessionId } = req.body;
        if (!message || message.trim().length === 0) {
            return res.status(400).json({ error: 'Pesan kosong' });
        }
        if (message.length > 2000) {
            return res.status(400).json({ error: 'Pesan maksimal 2000 karakter' });
        }

        res.setHeader('Content-Type', 'text/event-stream');
        res.setHeader('Cache-Control', 'no-cache');
        res.setHeader('Connection', 'keep-alive');

        const session = sessionGetOrCreate(sessionId);
        res.write(`data: ${JSON.stringify({ sessionId: session.id })}\n\n`);
        
        sessionAddMessage(session.id, 'user', message, null, null, 'user');

        const classification = classifyQuestion(message);
        if (classification.action === 'redirect') {
            const redirectMsg = generateRedirectMessage(classification);
            res.write(`data: ${JSON.stringify({ meta: { source: 'redirect' } })}\n\n`);
            res.write(`data: ${JSON.stringify({ delta: redirectMsg })}\n\n`);
            sessionAddMessage(session.id, 'assistant', redirectMsg, null, null, 'redirect');
            await unansweredAdd(message, session.id);
            trackEvent('out_of_scope', session.id);
            res.write(`data: ${JSON.stringify({ done: true })}\n\n`);
            return res.end();
        }

        let memoryHit = false;
        if (CONFIG.memoryEnabled && memoryItems.length > 0) {
            const memResult = memorySearch(message, memoryItems, CONFIG.memoryMinScore);
            if (memResult && memResult.score >= CONFIG.memoryMinScore) {
                const valid = validateMemoryRelevance(message, memResult.item);
                if (valid) {
                    console.log(`[CHAT] Memori hit: "${memResult.item.question}" (skor: ${memResult.score})`);
                    memoryHit = true;
                    memResult.item.hit = (memResult.item.hit || 0) + 1;
                    await memorySave();
                    
                    res.write(`data: ${JSON.stringify({ meta: { source: 'memory', confidence: memResult.score } })}\n\n`);
                    
                    const cleanMemoryAnswer = cleanAIText(memResult.item.answer);
                    for (let i = 0; i < cleanMemoryAnswer.length; i += 8) {
                        res.write(`data: ${JSON.stringify({ delta: cleanMemoryAnswer.slice(i, i + 8) })}\n\n`);
                    }
                    
                    sessionAddMessage(session.id, 'assistant', cleanMemoryAnswer, null, null, 'memory');
                    trackEvent('memory', session.id);
                    await addFeedback(message, cleanMemoryAnswer, 'good', session.id, { source: 'memory_auto' }).catch(() => {});
                    res.write(`data: ${JSON.stringify({ done: true })}\n\n`);
                    return res.end();
                }
            }
        }

        let ragChunks = [];
        let ragConfidence = 0;
        if (knowledgeChunks.length > 0) {
            const ragResult = await searchKnowledge(message, 6);
            ragChunks = ragResult.chunks;
            ragConfidence = ragResult.confidence || 0;
        }

        let contextText = '';
        if (ragChunks.length > 0 && ragConfidence >= 40) {
            contextText = ragChunks.map(c => c.text).join('\n\n---\n\n');
            res.write(`data: ${JSON.stringify({ meta: { context: ragChunks.length, confidence: ragConfidence } })}\n\n`);
        } else {
            res.write(`data: ${JSON.stringify({ meta: { context: 0, confidence: 0 } })}\n\n`);
        }

        const activeProviders = PROVIDERS_CONFIG.filter(p => p.enabled !== false && (p.roles || ['chat']).includes('chat'));
        if (activeProviders.length === 0) {
            res.write(`data: ${JSON.stringify({ error: 'Tidak ada provider AI aktif.' })}\n\n`);
            return res.end();
        }

        let systemPrompt = CONFIG.systemInstruction;
        if (contextText) {
            systemPrompt += `\n\n=== BUKU PENGETAHUAN ===\n${contextText}\n=== AKHIR BUKU PENGETAHUAN ===`;
        }

        const conversation = [];
        if (CONFIG.conversationHistoryEnabled) {
            const historySize = CONFIG.conversationHistorySize || 20;
            const history = session.messages.slice(-historySize - 1);
            for (const msg of history) {
                conversation.push({ role: msg.role, text: msg.text });
            }
        } else {
            conversation.push({ role: 'user', text: message });
        }

        let llmResult;
        try {
            llmResult = await callWithFallback(activeProviders, {
                systemPrompt: systemPrompt,
                conversation: conversation,
                fileData: null,
                fileMimeType: null
            });
        } catch (err) {
            console.error('[CHAT] Semua provider gagal:', err.message);
            notifAdd('danger', 'Semua Provider Gagal', err.message, 'danger');
            res.write(`data: ${JSON.stringify({ error: 'Maaf, sistem AI sedang sibuk.' })}\n\n`);
            return res.end();
        }

        const rawText = llmResult.text || '';
        const cleanAnswer = cleanAIText(rawText);
        const providerName = llmResult.providerName || 'Unknown';
        const modelName = llmResult.modelName || 'Unknown';

        const refusalPatterns = [
            /belum ada di buku/i,
            /tidak ada di buku/i,
            /tidak tahu/i,
            /tidak ditemukan/i,
            /hubungi petugas/i,
            /datang langsung ke kantor/i
        ];
        const isRefusal = refusalPatterns.some(p => p.test(cleanAnswer));

        if (isRefusal) {
            console.log(`[CHAT] Penolakan terdeteksi`);
            res.write(`data: ${JSON.stringify({ meta: { source: 'refusal' } })}\n\n`);
            res.write(`data: ${JSON.stringify({ delta: cleanAnswer })}\n\n`);
            sessionAddMessage(session.id, 'assistant', cleanAnswer, providerName, modelName, 'refusal');
            await unansweredAdd(message, session.id);
            trackEvent('refusal', session.id);
        } else {
            res.write(`data: ${JSON.stringify({ meta: { provider: providerName, model: modelName, source: 'ai' } })}\n\n`);
            
            for (let i = 0; i < cleanAnswer.length; i += 8) {
                res.write(`data: ${JSON.stringify({ delta: cleanAnswer.slice(i, i + 8) })}\n\n`);
            }
            
            sessionAddMessage(session.id, 'assistant', cleanAnswer, providerName, modelName, 'ai');
            trackEvent('answer', session.id);
            if (ragConfidence >= 70) {
                trackEvent('rag', session.id);
            }

            if (CONFIG.memoryEnabled && contextText && ragConfidence >= 40 && cleanAnswer.length >= 50) {
                try {
                    await memoryAdd(message, cleanAnswer, memoryItems, CONFIG.memorySaveThreshold);
                } catch (memErr) {
                    console.warn('[CHAT] Gagal simpan memori:', memErr.message);
                }
            }
        }

        res.write(`data: ${JSON.stringify({ done: true })}\n\n`);
        res.end();

    } catch (err) {
        console.error('[CHAT] Error fatal:', err);
        if (!res.headersSent) {
            res.status(500).json({ error: 'Terjadi kesalahan sistem' });
        } else {
            res.end();
        }
    }
});

// ============================================================
// MEMORY AI ENDPOINTS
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


// ============================================================
// START SERVER
// ============================================================
const PORT = process.env.PORT || 3000;

if (USE_DB) {
    const health = await healthCheck();
    if (!health.ok) {
        console.error('FATAL: Gagal konek ke PostgreSQL:', health.error);
        process.exit(1);
    }

    try {
        const fsMod = await import('fs');
        const pathMod = await import('path');
        const { fileURLToPath } = await import('url');
        const dir = pathMod.dirname(fileURLToPath(import.meta.url));
        const schemaPath = pathMod.join(dir, 'db', 'schema.sql');
        if (fsMod.existsSync(schemaPath)) {
            const sql = fsMod.readFileSync(schemaPath, 'utf-8');
            const dbMod = await import('./lib/db.js');
            await dbMod.query(sql);
            console.log('[DB] Schema otomatis dicek/dibuat.');
        }
    } catch (e) {
        console.warn('[DB] Auto-migrate gagal:', e.message);
    }

    console.log('[DB] PostgreSQL terhubung & schema siap.');
}

CONFIG = await loadConfig();
PROVIDERS_CONFIG = await loadProviders();

await notifInit();
await unansweredInit();
await sessionInit();

app.listen(PORT, async () => {
    await feedbackInit();
    await learningInit();
    await summarizerInit();
    await memoryInit();

    console.log('============================================');
    console.log(`CATY siap di http://localhost:${PORT}`);
    console.log(`Warga  : http://localhost:${PORT}/`);
    console.log(`Admin  : http://localhost:${PORT}/admin/`);
    
    console.log(`Memori         : ${memoryItems.length} item`);
    console.log(`Knowledge      : ${knowledgeChunks.length} chunk`);
    console.log(`Unanswered     : ${unansweredQuestions.filter(u => !u.resolved).length} pending`);
    console.log('============================================');

    const loaded = brain.load();
    if (!loaded) {
        console.log('[GRAPH] Tidak ada graph tersimpan, akan dibangun dari knowledge...');
    }

    loadKnowledge();

    const gs = brain.getStats();
    console.log(`[GRAPH] Total: ${gs.nodes} nodes, ${gs.edges} edges`);

    setTimeout(() => {
        const ragStats = hybridRAG.getStats();
        console.log('============================================');
        console.log(`RAG Hybrid  : BM25=${ragStats.bm25Docs} docs`);
        console.log(`Embedding   : ${ragStats.embedding?.indexedChunks || 0}/${ragStats.embedding?.totalChunks || 0} chunks`);
        console.log(`Query Cache : ${ragStats.cache?.size || 0} entries (HitRate ${ragStats.cache?.hitRate || '0%'})`);
        console.log('============================================');
        console.log('');
    }, 3000);
});