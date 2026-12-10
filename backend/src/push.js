'use strict';
// Notificações no celular (Web Push): "faltam 10 min" e "você passou do horário".
// Funciona com o app fechado. No iPhone, só com o app instalado na tela inicial (iOS 16.4+).
// As chaves VAPID são geradas no primeiro start e guardadas em data/vapid.json.

const fs = require('fs');
const path = require('path');
const webpush = require('web-push');
const { db, DATA_DIR } = require('./core');

const ARQ = path.join(DATA_DIR, 'vapid.json');
function chaves() {
    if (process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY) return { publicKey: process.env.VAPID_PUBLIC_KEY, privateKey: process.env.VAPID_PRIVATE_KEY };
    if (fs.existsSync(ARQ)) return JSON.parse(fs.readFileSync(ARQ, 'utf8'));
    const k = webpush.generateVAPIDKeys();
    fs.writeFileSync(ARQ, JSON.stringify(k), { mode: 0o600 });
    return k;
}
const VAPID = chaves();
webpush.setVapidDetails(process.env.VAPID_SUBJECT || 'mailto:contato@gympulse.app', VAPID.publicKey, VAPID.privateKey);

db.exec(`
    CREATE TABLE IF NOT EXISTS fone_push (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        cliente_id INTEGER NOT NULL REFERENCES fone_clientes(id),
        endpoint TEXT UNIQUE NOT NULL,
        p256dh TEXT NOT NULL,
        auth TEXT NOT NULL,
        created_at TEXT NOT NULL
    );
`);

function inscrever(clienteId, sub) {
    const endpoint = String(sub?.endpoint || '');
    const p256dh = String(sub?.keys?.p256dh || '');
    const auth = String(sub?.keys?.auth || '');
    if (!/^https:\/\//.test(endpoint) || endpoint.length > 1000 || !p256dh || !auth) return false;
    db.prepare(`INSERT INTO fone_push (cliente_id, endpoint, p256dh, auth, created_at) VALUES (?, ?, ?, ?, ?)
                ON CONFLICT(endpoint) DO UPDATE SET cliente_id = excluded.cliente_id, p256dh = excluded.p256dh, auth = excluded.auth`)
        .run(clienteId, endpoint, p256dh, auth, new Date().toISOString());
    return true;
}
const desinscrever = (clienteId, endpoint) => db.prepare('DELETE FROM fone_push WHERE cliente_id = ? AND endpoint = ?').run(clienteId, String(endpoint || ''));
const temInscricao = (clienteId) => Boolean(db.prepare('SELECT 1 FROM fone_push WHERE cliente_id = ? LIMIT 1').get(clienteId));

async function enviar(clienteId, msg) {
    const subs = db.prepare('SELECT * FROM fone_push WHERE cliente_id = ?').all(clienteId);
    let ok = 0;
    for (const s of subs) {
        try {
            await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, JSON.stringify(msg), { TTL: 600, urgency: 'high' });
            ok++;
        } catch (err) {
            // 404/410 = a pessoa desinstalou ou bloqueou: some com a inscrição
            if (err.statusCode === 404 || err.statusCode === 410) db.prepare('DELETE FROM fone_push WHERE id = ?').run(s.id);
            else console.error('Push falhou', s.id, err.statusCode || err.message);
        }
    }
    return ok;
}

/** Roda a cada 30 s: avisa quem está perto do fim ou atrasado (uma vez cada). */
function iniciarAvisos({ toleranciaMin }) {
    const nome = (a) => db.prepare('SELECT marca, modelo FROM fones WHERE id = ?').get(a.fone_id);
    setInterval(async () => {
        const agora = Date.now();
        const ativos = db.prepare(`SELECT * FROM fone_alugueis WHERE status = 'ativo' AND (aviso_fim IS NULL OR aviso_atraso IS NULL)`).all();
        for (const a of ativos) {
            const rest = Date.parse(a.fim) - agora;
            const f = nome(a);
            const url = `./#/aluguel/${a.id}`;
            if (!a.aviso_fim && rest > 0 && rest <= 10 * 60000 && a.minutos > 15) {
                db.prepare('UPDATE fone_alugueis SET aviso_fim = ? WHERE id = ?').run(new Date().toISOString(), a.id);
                await enviar(a.cliente_id, { titulo: `⏱ Faltam ${Math.ceil(rest / 60000)} min`, corpo: `Seu ${f.marca} ${f.modelo} está acabando. Devolva na recepção ou adicione mais tempo.`, url, tag: `fim-${a.id}` });
            } else if (!a.aviso_atraso && rest < -toleranciaMin() * 60000) {
                db.prepare('UPDATE fone_alugueis SET aviso_atraso = ? WHERE id = ?').run(new Date().toISOString(), a.id);
                await enviar(a.cliente_id, { titulo: '🚨 Passou do horário', corpo: `Devolva o ${f.marca} ${f.modelo} na recepção: a multa por atraso já começou a contar.`, url, tag: `atraso-${a.id}` });
            }
        }
    }, 30000).unref();
}

module.exports = { chavePublica: VAPID.publicKey, inscrever, desinscrever, temInscricao, enviar, iniciarAvisos };
