'use strict';
// Configuração, banco, utilitários, upload e login do painel.

const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const multer = require('multer');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { DatabaseSync } = require('node:sqlite');

const ROOT = path.join(__dirname, '..');
try { process.loadEnvFile(path.join(ROOT, '.env')); } catch { /* .env é opcional */ }

// ==================== CONFIG ====================
const PORT = Number(process.env.PORT) || 5070; // 5060 é bloqueada pelos navegadores
const TZ = process.env.TZ_LOCAL || 'America/Sao_Paulo';
// DATA_DIR / UPLOADS_DIR: aponte para uma pasta fora da pasta do deploy (ex.: Hostinger), senão os dados somem a cada publicação
const DATA_DIR = process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR) : path.join(ROOT, 'data');
const UPLOADS_DIR = process.env.UPLOADS_DIR ? path.resolve(process.env.UPLOADS_DIR) : path.join(ROOT, 'uploads');
const FRONTEND_DIR = path.join(ROOT, '..', 'frontend');

fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(UPLOADS_DIR, { recursive: true });

function loadJwtSecret() {
    if (process.env.JWT_SECRET) return process.env.JWT_SECRET;
    const file = path.join(DATA_DIR, 'jwt_secret');
    if (fs.existsSync(file)) return fs.readFileSync(file, 'utf8').trim();
    const secret = crypto.randomBytes(48).toString('hex');
    fs.writeFileSync(file, secret, { mode: 0o600 });
    return secret;
}
const JWT_SECRET = loadJwtSecret();

// ==================== BANCO ====================
const db = new DatabaseSync(path.join(DATA_DIR, 'fones.db'));
db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;

    CREATE TABLE IF NOT EXISTS admins (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        username TEXT UNIQUE NOT NULL,
        password TEXT NOT NULL,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        value TEXT
    );
`);

// Primeiro acesso ao painel: senha vem de ADMIN_PASSWORD ou é gerada e mostrada uma única vez.
if (db.prepare('SELECT COUNT(*) AS n FROM admins').get().n === 0) {
    const username = process.env.ADMIN_USER || 'admin';
    const password = process.env.ADMIN_PASSWORD || crypto.randomBytes(6).toString('base64url');
    db.prepare('INSERT INTO admins (username, password) VALUES (?, ?)').run(username, bcrypt.hashSync(password, 10));
    console.log(`✅ Painel criado: usuário "${username}"` +
        (process.env.ADMIN_PASSWORD ? ' (senha de ADMIN_PASSWORD)' : `, senha "${password}". Troque no painel.`));
}

// ==================== HELPERS ====================
class HttpError extends Error {
    constructor(status, message) { super(message); this.status = status; }
}

const toBool = (v, fallback) => {
    if (v === undefined || v === null || v === '') return fallback;
    return v === true || v === 1 || v === '1' || v === 'true' || v === 'on' ? 1 : 0;
};
const toInt = (v, fallback) => {
    const n = parseInt(v, 10);
    return Number.isFinite(n) ? n : fallback;
};
const clean = (v) => (typeof v === 'string' ? v.trim() : v ?? null) || null;

/** Telefone só com dígitos, sem DDI 55 (10 ou 11 dígitos), ou null. */
function normalizePhone(value) {
    let d = String(value || '').replace(/\D/g, '');
    if ((d.length === 12 || d.length === 13) && d.startsWith('55')) d = d.slice(2);
    return d.length === 10 || d.length === 11 ? d : null;
}

function removeUpload(url) {
    if (!url || !url.startsWith('/uploads/')) return;
    fs.rm(path.join(UPLOADS_DIR, path.basename(url)), { force: true }, () => {});
}

// ==================== UPLOAD ====================
const MIME_EXT = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/gif': '.gif', 'image/webp': '.webp' };
const upload = multer({
    storage: multer.diskStorage({
        destination: UPLOADS_DIR,
        filename: (req, file, cb) => cb(null, `${Date.now()}-${crypto.randomBytes(4).toString('hex')}${MIME_EXT[file.mimetype]}`),
    }),
    limits: { fileSize: 10 * 1024 * 1024, files: 1 },
    fileFilter: (req, file, cb) => {
        if (MIME_EXT[file.mimetype]) cb(null, true);
        else cb(new HttpError(400, 'Formato não suportado. Envie JPG, PNG, GIF ou WEBP.'));
    },
});

// ==================== LOGIN DO PAINEL ====================
const findAdmin = (id) => db.prepare('SELECT id, username, created_at FROM admins WHERE id = ?').get(toInt(id, -1));
const signToken = (admin) => jwt.sign({ id: admin.id }, JWT_SECRET, { expiresIn: '7d' });

function adminOnly(req, res, next) {
    const header = req.headers.authorization || '';
    const token = header.startsWith('Bearer ') ? header.slice(7) : null;
    if (!token) return res.status(401).json({ message: 'Faça login para continuar' });
    try {
        const payload = jwt.verify(token, JWT_SECRET);
        const admin = findAdmin(payload.id);
        if (!admin) return res.status(401).json({ message: 'Sessão inválida' });
        req.admin = admin;
        next();
    } catch {
        res.status(401).json({ message: 'Sessão expirada, faça login de novo' });
    }
}

// Limite simples de tentativas por IP.
function rateLimiter(max, windowMs) {
    const hits = new Map();
    const limiter = (req, res, next) => {
        const t = Date.now();
        const entry = hits.get(req.ip);
        if (entry && entry.reset > t && entry.count >= max) {
            return res.status(429).json({ message: 'Muitas tentativas. Tente de novo em alguns minutos.' });
        }
        if (!entry || entry.reset <= t) hits.set(req.ip, { count: 0, reset: t + windowMs });
        hits.get(req.ip).count++;
        next();
    };
    limiter.reset = (req) => hits.delete(req.ip);
    return limiter;
}

module.exports = {
    PORT, TZ, DATA_DIR, UPLOADS_DIR, FRONTEND_DIR,
    db, bcrypt, HttpError, toBool, toInt, clean, normalizePhone, removeUpload, upload,
    findAdmin, signToken, adminOnly, rateLimiter,
};
