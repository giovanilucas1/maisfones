'use strict';

const path = require('path');
const fs = require('fs');
const express = require('express');
const multer = require('multer');
const { PORT, UPLOADS_DIR, FRONTEND_DIR, db } = require('./src/core');

const app = express();
if (process.env.TRUST_PROXY) app.set('trust proxy', process.env.TRUST_PROXY);
app.disable('x-powered-by');
app.use((req, res, next) => {
    res.set('X-Content-Type-Options', 'nosniff');
    res.set('Referrer-Policy', 'strict-origin-when-cross-origin');
    next();
});
app.use(express.json({ limit: '1mb' }));

// ==================== API ====================
require('./src/routes/auth')(app);
require('./src/routes/fones')(app);
// Endereço público do app (APP_URL). Os QRs do painel e da recepção apontam sempre para ele,
// mesmo que o painel tenha sido aberto por outro endereço.
const appUrl = () => (process.env.APP_URL || '').trim().replace(/\/+$/, '') || null;
app.get('/api/app', (req, res) => res.json({ app_url: appUrl() }));
app.get('/api/health', (req, res) => res.json({ ok: true, pagamento: require('./src/pagamento').nome, app_url: appUrl(), hora: new Date().toISOString() }));
app.use('/api', (req, res) => res.status(404).json({ message: 'Rota da API não encontrada' }));

// ==================== ARQUIVOS ESTÁTICOS ====================
app.use('/uploads', express.static(UPLOADS_DIR, { maxAge: '30d', immutable: true }));
app.use(express.static(FRONTEND_DIR, {
    extensions: ['html'],
    maxAge: '1h',
    setHeaders: (res, file) => {
        if (/\.(html|css|js)$/.test(file)) res.setHeader('Cache-Control', 'no-cache');
        if (file.endsWith('.webmanifest')) res.setHeader('Content-Type', 'application/manifest+json; charset=utf-8');
    },
}));

// O app do cliente fica na raiz; o painel, em /admin
app.use((req, res) => {
    if (req.method !== 'GET') return res.status(404).end();
    res.setHeader('Cache-Control', 'no-cache');
    const page = req.path.startsWith('/admin') ? path.join('admin', 'index.html') : 'index.html';
    res.sendFile(path.join(FRONTEND_DIR, page));
});

// ==================== ERROS ====================
app.use((err, req, res, next) => {
    if (req.file) fs.rm(req.file.path, { force: true }, () => {});
    for (const lista of Object.values(req.files || {})) for (const f of [].concat(lista)) fs.rm(f.path, { force: true }, () => {});
    let status = err.status || 500;
    let message = err.message;
    if (err instanceof multer.MulterError) {
        status = 400;
        message = err.code === 'LIMIT_FILE_SIZE' ? 'Arquivo muito grande' : 'Erro no upload do arquivo';
    } else if (err.type === 'entity.parse.failed') {
        status = 400;
        message = 'JSON inválido';
    } else if (status === 500) { // 502 = o gateway falhou: a mensagem já é amigável
        console.error(err);
        message = 'Erro interno do servidor';
    }
    res.status(status).json(err.token ? { message, token: err.token } : { message });
});

// ==================== START ====================
const server = app.listen(PORT, () => {
    console.log(`🎧 GymPulse rodando em http://localhost:${PORT}  (painel: /admin)`);
});

function shutdown() {
    server.close(() => {
        db.close();
        process.exit(0);
    });
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
