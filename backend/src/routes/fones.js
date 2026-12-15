'use strict';
// Aluguel de fones de ouvido: a pessoa lê o QR do fone, escolhe o plano, paga (Pix ou cartão)
// e o aluguel é liberado sozinho quando o pagamento cai. Se devolver depois do horário, paga multa.
//
// O cliente não tem senha: no primeiro aluguel o servidor devolve um token aleatório que o
// PWA guarda no celular e manda no cabeçalho X-Cliente. No banco fica só o hash dele.

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const multer = require('multer');
const {
    db, HttpError, TZ, UPLOADS_DIR, toInt, toBool, clean, normalizePhone, removeUpload, adminOnly, rateLimiter,
} = require('../core');

// Upload do cadastro de fone: foto (imagem) e modelo 3D (.glb, o formato 3D da web)
const IMG_EXT = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/gif': '.gif', 'image/webp': '.webp' };
const uploadFone = multer({
    storage: multer.diskStorage({
        destination: UPLOADS_DIR,
        filename: (req, file, cb) => cb(null, `${Date.now()}-${crypto.randomBytes(4).toString('hex')}${file.fieldname === 'modelo3d' ? '.glb' : IMG_EXT[file.mimetype]}`),
    }),
    limits: { fileSize: 30 * 1024 * 1024, files: 2 },
    fileFilter: (req, file, cb) => {
        if (file.fieldname === 'foto' && IMG_EXT[file.mimetype]) return cb(null, true);
        if (file.fieldname === 'modelo3d' && path.extname(file.originalname).toLowerCase() === '.glb') return cb(null, true);
        cb(new HttpError(400, file.fieldname === 'modelo3d' ? 'O modelo 3D precisa ser um arquivo .glb' : 'Foto: envie JPG, PNG, GIF ou WEBP.'));
    },
}).fields([{ name: 'foto', maxCount: 1 }, { name: 'modelo3d', maxCount: 1 }]);
const gateway = require('../pagamento');
const push = require('../push');

// ==================== BANCO ====================
db.exec(`
    CREATE TABLE IF NOT EXISTS fones (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        codigo TEXT UNIQUE NOT NULL,          -- vai no QR colado no fone (ex.: JBL01)
        marca TEXT NOT NULL,
        modelo TEXT NOT NULL,
        descricao TEXT,
        foto_url TEXT,
        ativo INTEGER DEFAULT 1,
        ordem INTEGER DEFAULT 0,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS fone_planos (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        nome TEXT NOT NULL,
        minutos INTEGER NOT NULL,
        preco_centavos INTEGER NOT NULL,
        ativo INTEGER DEFAULT 1,
        ordem INTEGER DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS fone_clientes (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        token_hash TEXT UNIQUE NOT NULL,
        nome TEXT NOT NULL,
        celular TEXT NOT NULL,
        cpf TEXT NOT NULL,
        cartao_token TEXT,                   -- token do gateway, nunca o número do cartão
        cartao_bandeira TEXT,
        cartao_final TEXT,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS fone_alugueis (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        fone_id INTEGER NOT NULL REFERENCES fones(id),
        cliente_id INTEGER NOT NULL REFERENCES fone_clientes(id),
        plano_nome TEXT NOT NULL,
        minutos INTEGER NOT NULL,
        valor_centavos INTEGER NOT NULL,
        status TEXT NOT NULL DEFAULT 'aguardando', -- aguardando | ativo | devolvido | cancelado
        reservado_ate TEXT,                  -- aguardando pagamento: o fone fica segurado até aqui
        inicio TEXT,
        fim TEXT,
        devolvido_em TEXT,
        devolvido_por TEXT,                  -- cliente | academia
        multa_centavos INTEGER DEFAULT 0,
        multa_status TEXT,                   -- pendente | paga | dispensada
        created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_fone_alugueis_fone ON fone_alugueis (fone_id, status);
    CREATE INDEX IF NOT EXISTS idx_fone_alugueis_cliente ON fone_alugueis (cliente_id, status);

    CREATE TABLE IF NOT EXISTS fone_pagamentos (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        aluguel_id INTEGER NOT NULL REFERENCES fone_alugueis(id),
        tipo TEXT NOT NULL,                  -- aluguel | renovacao | multa
        metodo TEXT NOT NULL,                -- pix | cartao
        valor_centavos INTEGER NOT NULL,
        minutos INTEGER,                     -- renovação: quanto tempo soma
        plano_nome TEXT,
        status TEXT NOT NULL DEFAULT 'pendente', -- pendente | pago | recusado | expirado
        gateway TEXT,
        gateway_id TEXT,
        pix_copia_cola TEXT,
        expira_em TEXT,
        created_at TEXT NOT NULL,
        pago_em TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_fone_pagamentos_aluguel ON fone_pagamentos (aluguel_id);
`);

{
    const insert = db.prepare('INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)');
    insert.run('fone_multa_hora', '500');     // R$ 5,00 por hora (ou fração) de atraso
    insert.run('fone_tolerancia_min', '10');  // minutos de tolerância antes de cobrar
}

// Planos padrão (o dono ajusta no painel, aba Planos)
if (db.prepare('SELECT COUNT(*) AS n FROM fone_planos').get().n === 0) {
    const ins = db.prepare('INSERT INTO fone_planos (nome, minutos, preco_centavos, ordem) VALUES (?, ?, ?, ?)');
    ins.run('1 hora', 60, 500, 1);
    ins.run('Semana', 7 * 24 * 60, 2500, 2);
    ins.run('Mês', 30 * 24 * 60, 8000, 3);
}
// Migração: tipo e cor do fone (usados no modelo 3D do app)
//   tipo: 'cabeca' (headband, sobre a orelha) | 'ouvido' (estojo + fones intra-auriculares, tipo AirPods)
const TIPOS = ['cabeca', 'ouvido'];
const HEX = /^#[0-9a-f]{6}$/i;
{
    const cols = db.prepare('PRAGMA table_info(fones)').all().map((c) => c.name);
    if (!cols.includes('tipo')) db.exec(`ALTER TABLE fones ADD COLUMN tipo TEXT NOT NULL DEFAULT 'cabeca'`);
    if (!cols.includes('cor')) db.exec(`ALTER TABLE fones ADD COLUMN cor TEXT NOT NULL DEFAULT '#1a1a1e'`);
    if (!cols.includes('modelo3d_url')) db.exec('ALTER TABLE fones ADD COLUMN modelo3d_url TEXT');
    // e-mail do pagador (o Mercado Pago exige) e avisos por notificação já enviados
    const colsC = db.prepare('PRAGMA table_info(fone_clientes)').all().map((c) => c.name);
    if (!colsC.includes('email')) db.exec('ALTER TABLE fone_clientes ADD COLUMN email TEXT');
    const colsA = db.prepare('PRAGMA table_info(fone_alugueis)').all().map((c) => c.name);
    if (!colsA.includes('aviso_fim')) db.exec('ALTER TABLE fone_alugueis ADD COLUMN aviso_fim TEXT');
    if (!colsA.includes('aviso_atraso')) db.exec('ALTER TABLE fone_alugueis ADD COLUMN aviso_atraso TEXT');
    const colsP = db.prepare('PRAGMA table_info(fone_pagamentos)').all().map((c) => c.name);
    if (!colsP.includes('sincronizado_em')) db.exec('ALTER TABLE fone_pagamentos ADD COLUMN sincronizado_em TEXT');
    db.exec('CREATE INDEX IF NOT EXISTS idx_fone_pagamentos_gateway ON fone_pagamentos (gateway_id)');
}
// O sistema começa sem fones: a academia cadastra os dela no painel.
// Limpeza única dos fones de exemplo que as versões antigas criavam sozinhas. Só apaga se o fone
// ainda for o exemplo (mesma marca e modelo) e nunca tiver sido alugado; com histórico, só desativa.
if (!db.prepare(`SELECT 1 FROM settings WHERE key = 'limpeza_fones_exemplo_v1'`).get()) {
    const EXEMPLOS = [['JBL01', 'JBL', 'Tune 520BT'], ['JBL02', 'JBL', 'Wave Buds'], ['PHI01', 'Philips', 'TAH4209']];
    const resultado = [];
    db.exec('BEGIN');
    try {
        for (const [codigo, marca, modelo] of EXEMPLOS) {
            const f = db.prepare('SELECT * FROM fones WHERE codigo = ? AND marca = ? AND modelo = ?').get(codigo, marca, modelo);
            if (!f) continue;
            const usado = db.prepare('SELECT COUNT(*) AS n FROM fone_alugueis WHERE fone_id = ?').get(f.id).n;
            if (usado) {
                db.prepare('UPDATE fones SET ativo = 0 WHERE id = ?').run(f.id);
                resultado.push(`${codigo} desativado (tem histórico)`);
            } else {
                db.prepare('DELETE FROM fones WHERE id = ?').run(f.id);
                resultado.push(`${codigo} removido`);
            }
        }
        db.prepare(`INSERT INTO settings (key, value) VALUES ('limpeza_fones_exemplo_v1', ?)`).run(new Date().toISOString());
        db.exec('COMMIT');
    } catch (err) {
        db.exec('ROLLBACK');
        throw err;
    }
    if (resultado.length) console.log(`🧹 Fones de exemplo: ${resultado.join(', ')}`);
}

// ==================== HELPERS ====================
const RESERVA_MIN = gateway.pixMinutos; // tempo para pagar o Pix antes de o fone voltar a ficar livre
const EMAIL = /^[^\s@]{1,64}@[^\s@]+\.[a-z]{2,}$/i;
const iso = (ms = Date.now()) => new Date(ms).toISOString();
const hash = (token) => crypto.createHash('sha256').update(String(token)).digest('hex');
const getSetting = (key, fallback) => toInt(db.prepare('SELECT value FROM settings WHERE key = ?').get(key)?.value, fallback);
const config = () => ({ multa_hora_centavos: getSetting('fone_multa_hora', 500), tolerancia_min: getSetting('fone_tolerancia_min', 10) });

function cpfValido(value) {
    const d = String(value || '').replace(/\D/g, '');
    if (d.length !== 11 || /^(\d)\1{10}$/.test(d)) return null;
    for (const len of [9, 10]) {
        let sum = 0;
        for (let i = 0; i < len; i++) sum += Number(d[i]) * (len + 1 - i);
        const dig = ((sum * 10) % 11) % 10;
        if (dig !== Number(d[len])) return null;
    }
    return d;
}

/** Libera fones reservados cujo Pix não foi pago a tempo. */
function expirarReservas() {
    const agora = iso();
    db.prepare(`UPDATE fone_pagamentos SET status = 'expirado' WHERE status = 'pendente' AND expira_em IS NOT NULL AND expira_em < ?`).run(agora);
    db.prepare(`UPDATE fone_alugueis SET status = 'cancelado' WHERE status = 'aguardando' AND reservado_ate < ?`).run(agora);
}

/** Multa de atraso: hora (ou fração) depois do fim, se passar da tolerância. */
function calcularMulta(aluguel, ateMs = Date.now()) {
    if (!aluguel.fim) return { atraso_min: 0, multa_centavos: 0 };
    const atrasoMin = Math.floor((ateMs - Date.parse(aluguel.fim)) / 60000);
    const { multa_hora_centavos, tolerancia_min } = config();
    if (atrasoMin <= tolerancia_min) return { atraso_min: Math.max(atrasoMin, 0), multa_centavos: 0 };
    return { atraso_min: atrasoMin, multa_centavos: Math.ceil(atrasoMin / 60) * multa_hora_centavos };
}

const foneById = (id) => db.prepare('SELECT * FROM fones WHERE id = ?').get(toInt(id, -1));
const aluguelById = (id) => db.prepare('SELECT * FROM fone_alugueis WHERE id = ?').get(toInt(id, -1));
const pagamentoById = (id) => db.prepare('SELECT * FROM fone_pagamentos WHERE id = ?').get(toInt(id, -1));
const planoAtivo = (id) => db.prepare('SELECT * FROM fone_planos WHERE id = ? AND ativo = 1').get(toInt(id, -1));

/** Fone ocupado = aluguel ativo ou reserva aguardando pagamento. Devolve o aluguel que ocupa, ou null. */
function ocupacao(foneId) {
    return db.prepare(`SELECT * FROM fone_alugueis WHERE fone_id = ? AND (status = 'ativo' OR (status = 'aguardando' AND reservado_ate > ?))
                       ORDER BY id DESC LIMIT 1`).get(foneId, iso()) || null;
}

const foneView = (f) => {
    const oc = ocupacao(f.id);
    return {
        id: f.id, codigo: f.codigo, marca: f.marca, modelo: f.modelo, descricao: f.descricao, foto_url: f.foto_url, tipo: f.tipo, cor: f.cor, modelo3d_url: f.modelo3d_url || null,
        ativo: f.ativo, ordem: f.ordem,
        disponivel: Boolean(f.ativo) && !oc,
        livre_em: oc?.status === 'ativo' ? oc.fim : null,
    };
};

const pagamentoView = (p) => p && ({
    id: p.id, tipo: p.tipo, metodo: p.metodo, valor_centavos: p.valor_centavos, plano_nome: p.plano_nome,
    status: p.status, pix_copia_cola: p.status === 'pendente' ? p.pix_copia_cola : null, expira_em: p.expira_em,
    created_at: p.created_at, pago_em: p.pago_em,
});

function aluguelView(a) {
    const f = foneById(a.fone_id);
    const pendente = db.prepare(`SELECT * FROM fone_pagamentos WHERE aluguel_id = ? AND status = 'pendente' ORDER BY id DESC LIMIT 1`).get(a.id);
    const multaAgora = a.status === 'ativo' ? calcularMulta(a) : { atraso_min: 0, multa_centavos: 0 };
    return {
        id: a.id, status: a.status, plano_nome: a.plano_nome, minutos: a.minutos, valor_centavos: a.valor_centavos,
        reservado_ate: a.reservado_ate, inicio: a.inicio, fim: a.fim, devolvido_em: a.devolvido_em, devolvido_por: a.devolvido_por,
        multa_centavos: a.status === 'ativo' ? multaAgora.multa_centavos : a.multa_centavos,
        multa_status: a.multa_status, atraso_min: multaAgora.atraso_min, created_at: a.created_at,
        fone: f ? { id: f.id, codigo: f.codigo, marca: f.marca, modelo: f.modelo, foto_url: f.foto_url, tipo: f.tipo, cor: f.cor, modelo3d_url: f.modelo3d_url || null } : null,
        pagamento_pendente: pagamentoView(pendente),
    };
}

const clienteView = (c) => ({
    nome: c.nome, celular: c.celular, cpf: c.cpf, email: c.email,
    // id do cartão no gateway: o celular usa para gerar o token com o CVV (não é dado sensível)
    cartao: c.cartao_token ? { bandeira: c.cartao_bandeira, final: c.cartao_final, id: gateway.lerCartaoSalvo(c.cartao_token)?.cartaoId || null } : null,
});
const pagadorDe = (c) => ({ nome: c.nome, cpf: c.cpf, email: c.email });

function clienteDoToken(req) {
    const token = req.headers['x-cliente'];
    if (!token || String(token).length < 20) return null;
    return db.prepare('SELECT * FROM fone_clientes WHERE token_hash = ?').get(hash(token)) || null;
}
function exigirCliente(req) {
    const c = clienteDoToken(req);
    if (!c) throw new HttpError(401, 'Não encontramos seu cadastro neste celular');
    return c;
}
function exigirEmail(cliente) {
    if (!cliente.email && !gateway.teste) throw new HttpError(400, 'Atualize seu cadastro com um e-mail para pagar');
}
function aluguelDoCliente(req) {
    const c = exigirCliente(req);
    const a = aluguelById(req.params.id);
    if (!a || a.cliente_id !== c.id) throw new HttpError(404, 'Aluguel não encontrado');
    return { cliente: c, aluguel: a };
}

// ==================== PAGAMENTO ====================
const eventos = require('../eventos');

/**
 * Marca o pagamento como pago e aplica o efeito dele. Idempotente (o aviso do gateway pode repetir).
 * Pix que caiu depois de a reserva expirar e o fone já estar com outra pessoa: devolve o dinheiro.
 */
function confirmarPagamento(pagamentoId) {
    const p = pagamentoById(pagamentoId);
    if (!p || p.status === 'pago' || p.status === 'estornado') return;
    const agora = Date.now();
    const a = aluguelById(p.aluguel_id);
    if (p.tipo === 'aluguel' && a.status === 'cancelado') {
        const outro = ocupacao(a.fone_id);
        if (outro && outro.id !== a.id) {
            db.prepare(`UPDATE fone_pagamentos SET status = 'estornado', pago_em = ? WHERE id = ?`).run(iso(agora), p.id);
            gateway.estornar(p.gateway_id).catch((err) => console.error('Falha ao estornar pagamento', p.id, err.message));
            eventos.emitir({ tipo: 'estorno', aluguel: a.id, pagamento: p.id });
            return;
        }
    }
    db.exec('BEGIN');
    try {
        db.prepare(`UPDATE fone_pagamentos SET status = 'pago', pago_em = ? WHERE id = ?`).run(iso(agora), p.id);
        if (p.tipo === 'aluguel' && (a.status === 'aguardando' || a.status === 'cancelado')) {
            // pago = liberado: o tempo começa a contar agora
            db.prepare(`UPDATE fone_alugueis SET status = 'ativo', inicio = ?, fim = ?, reservado_ate = NULL WHERE id = ?`)
                .run(iso(agora), iso(agora + a.minutos * 60000), a.id);
        } else if (p.tipo === 'renovacao' && a.status === 'ativo') {
            // soma a partir do fim atual (se estava atrasado, o tempo novo cobre o atraso) e libera novos avisos
            db.prepare('UPDATE fone_alugueis SET fim = ?, minutos = minutos + ?, valor_centavos = valor_centavos + ?, aviso_fim = NULL, aviso_atraso = NULL WHERE id = ?')
                .run(iso(Date.parse(a.fim) + p.minutos * 60000), p.minutos, p.valor_centavos, a.id);
        } else if (p.tipo === 'multa') {
            db.prepare(`UPDATE fone_alugueis SET multa_status = 'paga' WHERE id = ?`).run(a.id);
        }
        db.exec('COMMIT');
    } catch (err) {
        db.exec('ROLLBACK');
        throw err;
    }
    eventos.emitir({ tipo: 'pago', aluguel: a.id, pagamento: p.id, pagamento_tipo: p.tipo, valor_centavos: p.valor_centavos, fone: a.fone_id });
}

/** Pagamento recusado/cancelado no gateway: se era o aluguel, solta a reserva do fone. */
function falharPagamento(p, status) {
    db.prepare('UPDATE fone_pagamentos SET status = ? WHERE id = ? AND status = ?').run(status, p.id, 'pendente');
    if (p.tipo === 'aluguel') db.prepare(`UPDATE fone_alugueis SET status = 'cancelado' WHERE id = ? AND status = 'aguardando'`).run(p.aluguel_id);
}

/** Aplica o que o gateway diz sobre o pagamento (aviso do webhook ou conferência periódica). */
function aplicarStatusGateway(p, info) {
    if (!info) return;
    if (info.status === 'aprovado') {
        if (info.valorCentavos && info.valorCentavos < p.valor_centavos) {
            console.error(`Pagamento ${p.id}: valor pago (${info.valorCentavos}) menor que o cobrado (${p.valor_centavos}). Não liberado.`);
            return;
        }
        confirmarPagamento(p.id);
    } else if (info.status === 'recusado') falharPagamento(p, 'recusado');
    else if (info.status === 'cancelado' || info.status === 'estornado') falharPagamento(p, 'expirado');
}

/** Pergunta ao gateway como está um pagamento pendente (no máximo a cada 4 s por pagamento). */
async function sincronizar(p) {
    if (!p || p.status !== 'pendente' || !p.gateway_id || gateway.teste || p.gateway !== gateway.nome) return;
    if (p.sincronizado_em && Date.now() - Date.parse(p.sincronizado_em) < 4000) return;
    db.prepare('UPDATE fone_pagamentos SET sincronizado_em = ? WHERE id = ?').run(iso(), p.id);
    try {
        aplicarStatusGateway(p, await gateway.consultar(p.gateway_id));
    } catch (err) {
        console.error('Falha ao consultar pagamento', p.id, err.message);
    }
}

/**
 * Cria a cobrança. Pix: fica pendente até o gateway avisar. Cartão: cobra na hora
 * (pode ficar "em análise", e aí o aviso do gateway confirma depois).
 */
async function cobrar({ aluguel, cliente, tipo, metodo, valor, minutos = null, planoNome = null, cartao = null }) {
    const ins = db.prepare(`INSERT INTO fone_pagamentos (aluguel_id, tipo, metodo, valor_centavos, minutos, plano_nome, gateway, created_at)
                            VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(aluguel.id, tipo, metodo, valor, minutos, planoNome, gateway.nome, iso());
    const id = Number(ins.lastInsertRowid);
    const descricao = `GymPulse - aluguel de fone (${tipo === 'aluguel' ? planoNome : tipo === 'renovacao' ? `mais tempo: ${planoNome}` : 'multa de atraso'})`;
    const referencia = `gp-${id}`;
    const pagador = pagadorDe(cliente);

    try {
        if (metodo === 'pix') {
            const pix = await gateway.criarPix({ valorCentavos: valor, descricao, referencia, pagador, expiraEm: iso(Date.now() + RESERVA_MIN * 60000) });
            db.prepare('UPDATE fone_pagamentos SET gateway_id = ?, pix_copia_cola = ?, expira_em = ? WHERE id = ?').run(pix.id, pix.copiaCola, pix.expiraEm, id);
        } else {
            const r = await gateway.cobrarCartao({ token: cartao.token, valorCentavos: valor, descricao, referencia, pagador, cartao });
            db.prepare('UPDATE fone_pagamentos SET gateway_id = ?, status = ? WHERE id = ?').run(r.id, r.status === 'recusado' ? 'recusado' : 'pendente', id);
            if (r.status === 'recusado') return { pagamento: pagamentoById(id), recusado: r.motivo || 'Pagamento recusado pelo cartão' };
            if (r.status === 'aprovado') {
                confirmarPagamento(id);
                await guardarCartao(cliente, cartao);
            }
        }
    } catch (err) {
        db.prepare(`UPDATE fone_pagamentos SET status = 'recusado' WHERE id = ?`).run(id);
        throw err;
    }
    return { pagamento: pagamentoById(id) };
}

/**
 * Cartão do pedido. O PWA manda:
 *  - cartão novo: { token, bandeira, final, metodo_id, emissor_id, salvar }
 *  - cartão salvo: { salvo: true, token } (no Mercado Pago o token vem do id do cartão + CVV)
 */
function cartaoDoPedido(body, cliente) {
    const c = body.cartao || {};
    if (c.salvo || (!c.token && cliente?.cartao_token)) {
        if (!cliente?.cartao_token) throw new HttpError(400, 'Nenhum cartão salvo neste celular');
        const salvo = gateway.lerCartaoSalvo(cliente.cartao_token);
        if (salvo) {
            if (!c.token) throw new HttpError(400, 'Digite o código de segurança (CVV) do cartão');
            return { token: String(c.token).slice(0, 200), ...salvo, salvo: true };
        }
        return { token: cliente.cartao_token, salvo: true };
    }
    if (!c.token) throw new HttpError(400, 'Informe os dados do cartão');
    const final = String(c.final || '').replace(/\D/g, '').slice(-4);
    if (final.length !== 4) throw new HttpError(400, 'Cartão inválido');
    if (!gateway.teste && !c.metodo_id) throw new HttpError(400, 'Não reconhecemos a bandeira do cartão');
    return {
        token: String(c.token).slice(0, 200), bandeira: clean(c.bandeira)?.slice(0, 20) || 'Cartão', final,
        metodoId: clean(c.metodo_id)?.slice(0, 30), emissorId: clean(String(c.emissor_id ?? ''))?.slice(0, 20) || null, salvar: toBool(c.salvar, 0),
    };
}

/** Depois de aprovado, salva o cartão no gateway (se a pessoa pediu). Falhar aqui não desfaz o pagamento. */
async function guardarCartao(cliente, cartao) {
    if (!cartao || !cartao.salvar || cartao.salvo) return;
    try {
        const s = await gateway.salvarCartao({ token: cartao.token, pagador: pagadorDe(cliente), cartao });
        db.prepare('UPDATE fone_clientes SET cartao_token = ?, cartao_bandeira = ?, cartao_final = ? WHERE id = ?')
            .run(s.ref, s.bandeira || cartao.bandeira, s.final || cartao.final, cliente.id);
    } catch (err) {
        console.error('Não deu para salvar o cartão do cliente', cliente.id, err.message);
    }
}

/** Devolve o fone e cobra a multa (no cartão salvo, quando o gateway permite; senão fica pendente). */
async function devolver(aluguel, por) {
    if (aluguel.status !== 'ativo') throw new HttpError(409, 'Esse aluguel não está em andamento');
    const agora = Date.now();
    const { multa_centavos } = calcularMulta(aluguel, agora);
    db.prepare(`UPDATE fone_alugueis SET status = 'devolvido', devolvido_em = ?, devolvido_por = ?, multa_centavos = ?, multa_status = ? WHERE id = ?`)
        .run(iso(agora), por, multa_centavos, multa_centavos > 0 ? 'pendente' : null, aluguel.id);
    // cancela renovações em aberto
    db.prepare(`UPDATE fone_pagamentos SET status = 'expirado' WHERE aluguel_id = ? AND status = 'pendente' AND tipo = 'renovacao'`).run(aluguel.id);
    eventos.emitir({ tipo: 'devolvido', aluguel: aluguel.id, fone: aluguel.fone_id, por });

    if (multa_centavos > 0 && gateway.multaAutomatica) {
        const cliente = db.prepare('SELECT * FROM fone_clientes WHERE id = ?').get(aluguel.cliente_id);
        if (cliente?.cartao_token) {
            try {
                await cobrar({ aluguel, cliente, tipo: 'multa', metodo: 'cartao', valor: multa_centavos, cartao: { token: cliente.cartao_token, salvo: true } });
            } catch (err) {
                console.error('Multa automática falhou', aluguel.id, err.message);
            }
        }
    }
    return aluguelById(aluguel.id);
}

const multaEmAberto = (clienteId) => db.prepare(
    `SELECT * FROM fone_alugueis WHERE cliente_id = ? AND multa_status = 'pendente' LIMIT 1`).get(clienteId);

// ==================== ROTAS ====================
module.exports = function (app) {
    const pedidoLimiter = rateLimiter(120, 15 * 60 * 1000); // todo mundo no Wi-Fi da academia sai pelo mesmo IP

    // ----- Público (PWA) -----
    app.get('/api/fones/catalogo', (req, res) => {
        expirarReservas();
        const fones = db.prepare('SELECT * FROM fones WHERE ativo = 1 ORDER BY ordem, marca, modelo').all().map(foneView);
        const planos = db.prepare('SELECT id, nome, minutos, preco_centavos FROM fone_planos WHERE ativo = 1 ORDER BY ordem, minutos').all();
        res.json({ fones, planos, ...config(), teste: Boolean(gateway.teste), ...gateway.publico(), multa_automatica: gateway.multaAutomatica, exige_email: !gateway.teste, reserva_min: RESERVA_MIN });
    });

    app.get('/api/fones/eu', (req, res) => {
        expirarReservas();
        const c = exigirCliente(req);
        const alugueis = db.prepare(`SELECT * FROM fone_alugueis WHERE cliente_id = ? AND status <> 'cancelado'
                                     ORDER BY (status = 'ativo') DESC, (status = 'aguardando') DESC, id DESC LIMIT 15`).all(c.id);
        res.json({ cliente: clienteView(c), alugueis: alugueis.map(aluguelView), push: push.temInscricao(c.id) });
    });

    app.delete('/api/fones/eu/cartao', (req, res) => {
        const c = exigirCliente(req);
        db.prepare('UPDATE fone_clientes SET cartao_token = NULL, cartao_bandeira = NULL, cartao_final = NULL WHERE id = ?').run(c.id);
        res.json({ message: 'Cartão removido' });
    });

    app.post('/api/fones/alugar', pedidoLimiter, async (req, res) => {
        expirarReservas();
        const b = req.body || {};
        const fone = foneById(b.fone_id);
        if (!fone || !fone.ativo) throw new HttpError(404, 'Fone não encontrado');
        const plano = planoAtivo(b.plano_id);
        if (!plano) throw new HttpError(400, 'Escolha um plano');
        const metodo = b.metodo === 'cartao' ? 'cartao' : b.metodo === 'pix' ? 'pix' : null;
        if (!metodo) throw new HttpError(400, 'Escolha Pix ou cartão');

        const nome = clean(b.nome);
        if (!nome || nome.length < 3) throw new HttpError(400, 'Informe seu nome');
        const celular = normalizePhone(b.celular);
        if (!celular) throw new HttpError(400, 'Celular inválido (DDD + número)');
        const cpf = cpfValido(b.cpf);
        if (!cpf) throw new HttpError(400, 'CPF inválido');
        const email = clean(b.email)?.toLowerCase() || null;
        if (email && !EMAIL.test(email)) throw new HttpError(400, 'E-mail inválido');
        if (!email && !gateway.teste) throw new HttpError(400, 'Informe seu e-mail (o comprovante vai para ele)');

        let cliente = clienteDoToken(req);
        if (cliente && multaEmAberto(cliente.id)) throw new HttpError(409, 'Você tem uma multa de atraso em aberto. Pague antes de alugar de novo.');
        const cartao = metodo === 'cartao' ? cartaoDoPedido(b, cliente) : null;

        const oc = ocupacao(fone.id);
        if (oc) {
            // a própria pessoa voltou para a tela de pagamento: reaproveita a reserva
            if (!(cliente && oc.cliente_id === cliente.id && oc.status === 'aguardando')) throw new HttpError(409, 'Esse fone acabou de ser alugado. Escolha outro.');
            db.prepare(`UPDATE fone_pagamentos SET status = 'expirado' WHERE aluguel_id = ? AND status = 'pendente'`).run(oc.id);
            db.prepare(`UPDATE fone_alugueis SET status = 'cancelado' WHERE id = ?`).run(oc.id);
        }

        let novoToken = null;
        if (!cliente) {
            novoToken = crypto.randomBytes(24).toString('base64url');
            const r = db.prepare('INSERT INTO fone_clientes (token_hash, nome, celular, cpf, email) VALUES (?, ?, ?, ?, ?)').run(hash(novoToken), nome, celular, cpf, email);
            cliente = db.prepare('SELECT * FROM fone_clientes WHERE id = ?').get(r.lastInsertRowid);
        } else {
            db.prepare('UPDATE fone_clientes SET nome = ?, celular = ?, cpf = ?, email = COALESCE(?, email) WHERE id = ?').run(nome, celular, cpf, email, cliente.id);
            cliente = db.prepare('SELECT * FROM fone_clientes WHERE id = ?').get(cliente.id);
        }

        const agora = Date.now();
        const r = db.prepare(`INSERT INTO fone_alugueis (fone_id, cliente_id, plano_nome, minutos, valor_centavos, status, reservado_ate, created_at)
                              VALUES (?, ?, ?, ?, ?, 'aguardando', ?, ?)`)
            .run(fone.id, cliente.id, plano.nome, plano.minutos, plano.preco_centavos, iso(agora + RESERVA_MIN * 60000), iso(agora));
        const aluguel = aluguelById(r.lastInsertRowid);

        let out;
        try {
            out = await cobrar({ aluguel, cliente, tipo: 'aluguel', metodo, valor: plano.preco_centavos, planoNome: plano.nome, cartao });
        } catch (err) {
            db.prepare(`UPDATE fone_alugueis SET status = 'cancelado' WHERE id = ?`).run(aluguel.id);
            err.token = novoToken;
            throw err;
        }
        if (out.recusado) {
            db.prepare(`UPDATE fone_alugueis SET status = 'cancelado' WHERE id = ?`).run(aluguel.id);
            return res.status(402).json({ message: out.recusado, token: novoToken });
        }
        res.status(201).json({ token: novoToken, aluguel: aluguelView(aluguelById(aluguel.id)), pagamento: pagamentoView(out.pagamento) });
    });

    app.post('/api/fones/alugueis/:id/renovar', pedidoLimiter, async (req, res) => {
        const { cliente, aluguel } = aluguelDoCliente(req);
        if (aluguel.status !== 'ativo') throw new HttpError(409, 'Só dá para renovar um aluguel em andamento');
        const plano = planoAtivo(req.body?.plano_id);
        if (!plano) throw new HttpError(400, 'Escolha um plano');
        const metodo = req.body?.metodo === 'cartao' ? 'cartao' : 'pix';
        const cartao = metodo === 'cartao' ? cartaoDoPedido(req.body, cliente) : null;
        db.prepare(`UPDATE fone_pagamentos SET status = 'expirado' WHERE aluguel_id = ? AND status = 'pendente' AND tipo = 'renovacao'`).run(aluguel.id);

        exigirEmail(cliente);
        const out = await cobrar({ aluguel, cliente, tipo: 'renovacao', metodo, valor: plano.preco_centavos, minutos: plano.minutos, planoNome: plano.nome, cartao });
        if (out.recusado) throw new HttpError(402, out.recusado);
        res.json({ aluguel: aluguelView(aluguelById(aluguel.id)), pagamento: pagamentoView(out.pagamento) });
    });

    app.post('/api/fones/alugueis/:id/devolver', async (req, res) => {
        const { aluguel } = aluguelDoCliente(req);
        const a = await devolver(aluguel, 'cliente');
        res.json({ aluguel: aluguelView(a) });
    });

    app.post('/api/fones/alugueis/:id/pagar-multa', pedidoLimiter, async (req, res) => {
        const { cliente, aluguel } = aluguelDoCliente(req);
        if (aluguel.multa_status !== 'pendente') throw new HttpError(409, 'Não há multa em aberto nesse aluguel');
        const metodo = req.body?.metodo === 'cartao' ? 'cartao' : 'pix';
        const cartao = metodo === 'cartao' ? cartaoDoPedido(req.body, cliente) : null;
        db.prepare(`UPDATE fone_pagamentos SET status = 'expirado' WHERE aluguel_id = ? AND status = 'pendente' AND tipo = 'multa'`).run(aluguel.id);
        exigirEmail(cliente);
        const out = await cobrar({ aluguel, cliente, tipo: 'multa', metodo, valor: aluguel.multa_centavos, cartao });
        if (out.recusado) throw new HttpError(402, out.recusado);
        res.json({ aluguel: aluguelView(aluguelById(aluguel.id)), pagamento: pagamentoView(out.pagamento) });
    });

    // Cancelar o Pix antes de pagar (libera o fone na hora)
    app.post('/api/fones/alugueis/:id/cancelar', (req, res) => {
        const { aluguel } = aluguelDoCliente(req);
        if (aluguel.status !== 'aguardando') throw new HttpError(409, 'Esse aluguel não pode mais ser cancelado');
        for (const p of db.prepare(`SELECT * FROM fone_pagamentos WHERE aluguel_id = ? AND status = 'pendente'`).all(aluguel.id)) {
            if (p.gateway_id) gateway.cancelar(p.gateway_id);
        }
        db.prepare(`UPDATE fone_pagamentos SET status = 'expirado' WHERE aluguel_id = ? AND status = 'pendente'`).run(aluguel.id);
        db.prepare(`UPDATE fone_alugueis SET status = 'cancelado' WHERE id = ?`).run(aluguel.id);
        res.json({ message: 'Cancelado' });
    });

    app.get('/api/fones/pagamentos/:id', async (req, res) => {
        const c = exigirCliente(req);
        let p = pagamentoById(req.params.id);
        if (!p || aluguelById(p.aluguel_id)?.cliente_id !== c.id) throw new HttpError(404, 'Pagamento não encontrado');
        await sincronizar(p);
        expirarReservas();
        p = pagamentoById(p.id);
        res.json({ pagamento: pagamentoView(p), aluguel: aluguelView(aluguelById(p.aluguel_id)) });
    });

    // Só no modo teste: faz o papel do banco avisando que o Pix caiu.
    app.post('/api/fones/pagamentos/:id/simular', (req, res) => {
        if (!gateway.teste) throw new HttpError(404, 'Rota da API não encontrada');
        const c = exigirCliente(req);
        const p = pagamentoById(req.params.id);
        const a = p && aluguelById(p.aluguel_id);
        if (!a || a.cliente_id !== c.id) throw new HttpError(404, 'Pagamento não encontrado');
        if (p.status !== 'pendente') throw new HttpError(409, 'Esse Pix não está mais aguardando pagamento');
        confirmarPagamento(p.id);
        res.json({ pagamento: pagamentoView(pagamentoById(p.id)), aluguel: aluguelView(aluguelById(a.id)) });
    });

    // ----- Notificações no celular -----
    app.get('/api/fones/push/chave', (req, res) => res.json({ chave: push.chavePublica }));
    app.post('/api/fones/push', (req, res) => {
        const c = exigirCliente(req);
        if (!push.inscrever(c.id, req.body)) throw new HttpError(400, 'Inscrição de notificação inválida');
        res.json({ message: 'Pronto! Vamos te avisar antes de acabar o tempo.' });
    });
    app.delete('/api/fones/push', (req, res) => {
        const c = exigirCliente(req);
        push.desinscrever(c.id, req.body?.endpoint);
        res.json({ message: 'Notificações desligadas' });
    });
    push.iniciarAvisos({ toleranciaMin: () => config().tolerancia_min });

    // ----- Painel (admin) -----
    function foneFields(req, current = {}) {
        const b = req.body || {};
        const codigo = String(b.codigo ?? current.codigo ?? '').trim().toUpperCase().replace(/[^A-Z0-9-]/g, '');
        if (codigo.length < 2 || codigo.length > 20) throw new HttpError(400, 'Código do fone: 2 a 20 letras/números (ex.: JBL01)');
        const dup = db.prepare('SELECT id FROM fones WHERE codigo = ? AND id <> ?').get(codigo, current.id ?? -1);
        if (dup) throw new HttpError(409, 'Já existe um fone com esse código');
        const marca = b.marca !== undefined ? clean(b.marca) : current.marca;
        const modelo = b.modelo !== undefined ? clean(b.modelo) : current.modelo;
        if (!marca || !modelo) throw new HttpError(400, 'Informe marca e modelo');
        const arq = (campo) => req.files?.[campo]?.[0];
        let foto = current.foto_url ?? null;
        if (arq('foto')) foto = `/uploads/${arq('foto').filename}`;
        else if (b.removerFoto === '1') foto = null;
        let modelo3d = current.modelo3d_url ?? null;
        if (arq('modelo3d')) {
            const head = Buffer.alloc(4);
            const fd = fs.openSync(arq('modelo3d').path, 'r');
            fs.readSync(fd, head, 0, 4, 0);
            fs.closeSync(fd);
            if (head.toString('latin1') !== 'glTF') throw new HttpError(400, 'Esse arquivo não é um modelo 3D .glb válido');
            modelo3d = `/uploads/${arq('modelo3d').filename}`;
        } else if (b.removerModelo3d === '1') modelo3d = null;
        const tipo = b.tipo !== undefined ? String(b.tipo) : current.tipo ?? 'cabeca';
        if (!TIPOS.includes(tipo)) throw new HttpError(400, 'Tipo de fone inválido');
        const cor = b.cor !== undefined ? String(b.cor).trim() : current.cor ?? '#1a1a1e';
        if (!HEX.test(cor)) throw new HttpError(400, 'Cor inválida');
        return {
            codigo, marca, modelo, foto, modelo3d, tipo, cor: cor.toLowerCase(),
            descricao: b.descricao !== undefined ? clean(b.descricao) : current.descricao ?? null,
            ativo: toBool(b.ativo, current.ativo ?? 1),
            ordem: toInt(b.ordem, current.ordem ?? 0),
        };
    }

    app.get('/api/admin/fones', adminOnly, (req, res) => {
        expirarReservas();
        res.json(db.prepare('SELECT * FROM fones ORDER BY ordem, marca, modelo').all().map(foneView));
    });

    app.post('/api/admin/fones', adminOnly, uploadFone, (req, res) => {
        const f = foneFields(req);
        const r = db.prepare('INSERT INTO fones (codigo, marca, modelo, descricao, foto_url, modelo3d_url, tipo, cor, ativo, ordem) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
            .run(f.codigo, f.marca, f.modelo, f.descricao, f.foto, f.modelo3d, f.tipo, f.cor, f.ativo, f.ordem);
        res.status(201).json(foneView(foneById(r.lastInsertRowid)));
    });

    app.put('/api/admin/fones/:id', adminOnly, uploadFone, (req, res) => {
        const current = foneById(req.params.id);
        if (!current) throw new HttpError(404, 'Fone não encontrado');
        const f = foneFields(req, current);
        db.prepare('UPDATE fones SET codigo = ?, marca = ?, modelo = ?, descricao = ?, foto_url = ?, modelo3d_url = ?, tipo = ?, cor = ?, ativo = ?, ordem = ? WHERE id = ?')
            .run(f.codigo, f.marca, f.modelo, f.descricao, f.foto, f.modelo3d, f.tipo, f.cor, f.ativo, f.ordem, current.id);
        if (current.foto_url !== f.foto) removeUpload(current.foto_url);
        if (current.modelo3d_url !== f.modelo3d) removeUpload(current.modelo3d_url);
        res.json(foneView(foneById(current.id)));
    });

    app.delete('/api/admin/fones/:id', adminOnly, (req, res) => {
        const current = foneById(req.params.id);
        if (!current) throw new HttpError(404, 'Fone não encontrado');
        const usado = db.prepare('SELECT COUNT(*) AS n FROM fone_alugueis WHERE fone_id = ?').get(current.id).n;
        if (usado) {
            // tem histórico: só esconde, para não perder o registro dos aluguéis
            db.prepare('UPDATE fones SET ativo = 0 WHERE id = ?').run(current.id);
            return res.json({ message: 'O fone tem aluguéis no histórico, então foi só desativado' });
        }
        db.prepare('DELETE FROM fones WHERE id = ?').run(current.id);
        removeUpload(current.foto_url);
        removeUpload(current.modelo3d_url);
        res.json({ message: 'Fone removido' });
    });

    function planoFields(b, current = {}) {
        const nome = b.nome !== undefined ? clean(b.nome) : current.nome;
        if (!nome) throw new HttpError(400, 'Informe o nome do plano');
        const minutos = toInt(b.minutos, current.minutos);
        if (!minutos || minutos < 1) throw new HttpError(400, 'Duração inválida');
        const preco = b.preco_centavos !== undefined ? toInt(b.preco_centavos, -1) : current.preco_centavos;
        if (!(preco >= 100)) throw new HttpError(400, 'Preço mínimo: R$ 1,00');
        return { nome, minutos, preco, ativo: toBool(b.ativo, current.ativo ?? 1), ordem: toInt(b.ordem, current.ordem ?? 0) };
    }

    app.get('/api/admin/fones-planos', adminOnly, (req, res) => {
        res.json(db.prepare('SELECT * FROM fone_planos ORDER BY ordem, minutos').all());
    });
    app.post('/api/admin/fones-planos', adminOnly, (req, res) => {
        const p = planoFields(req.body || {});
        const r = db.prepare('INSERT INTO fone_planos (nome, minutos, preco_centavos, ativo, ordem) VALUES (?, ?, ?, ?, ?)')
            .run(p.nome, p.minutos, p.preco, p.ativo, p.ordem);
        res.status(201).json(db.prepare('SELECT * FROM fone_planos WHERE id = ?').get(r.lastInsertRowid));
    });
    app.put('/api/admin/fones-planos/:id', adminOnly, (req, res) => {
        const current = db.prepare('SELECT * FROM fone_planos WHERE id = ?').get(toInt(req.params.id, -1));
        if (!current) throw new HttpError(404, 'Plano não encontrado');
        const p = planoFields(req.body || {}, current);
        db.prepare('UPDATE fone_planos SET nome = ?, minutos = ?, preco_centavos = ?, ativo = ?, ordem = ? WHERE id = ?')
            .run(p.nome, p.minutos, p.preco, p.ativo, p.ordem, current.id);
        res.json(db.prepare('SELECT * FROM fone_planos WHERE id = ?').get(current.id));
    });
    app.delete('/api/admin/fones-planos/:id', adminOnly, (req, res) => {
        db.prepare('DELETE FROM fone_planos WHERE id = ?').run(toInt(req.params.id, -1));
        res.json({ message: 'Plano removido' });
    });

    app.get('/api/admin/fones-config', adminOnly, (req, res) => res.json(config()));
    app.put('/api/admin/fones-config', adminOnly, (req, res) => {
        const b = req.body || {};
        const multa = toInt(b.multa_hora_centavos, -1);
        const tol = toInt(b.tolerancia_min, -1);
        if (multa < 0 || tol < 0 || tol > 600) throw new HttpError(400, 'Valores inválidos');
        const up = db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
        up.run('fone_multa_hora', String(multa));
        up.run('fone_tolerancia_min', String(tol));
        res.json(config());
    });

    // Aluguéis: em andamento + histórico recente, com resumo do faturamento
    app.get('/api/admin/fones-alugueis', adminOnly, (req, res) => {
        expirarReservas();
        const rows = db.prepare(`
            SELECT a.*, c.nome AS cliente_nome, c.celular AS cliente_celular
            FROM fone_alugueis a JOIN fone_clientes c ON c.id = a.cliente_id
            WHERE a.status IN ('ativo', 'aguardando') OR a.multa_status = 'pendente' OR a.id IN (
                SELECT id FROM fone_alugueis WHERE status = 'devolvido' ORDER BY devolvido_em DESC LIMIT 30)
            ORDER BY (a.status = 'ativo') DESC, (a.status = 'aguardando') DESC, COALESCE(a.devolvido_em, a.created_at) DESC`).all();

        const dia = (ms) => new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ms));
        const hoje = dia(Date.now());
        const mes = hoje.slice(0, 7);
        let totalHoje = 0;
        let totalMes = 0;
        const pagos = db.prepare(`SELECT valor_centavos, pago_em FROM fone_pagamentos WHERE status = 'pago' AND pago_em >= ?`)
            .all(iso(Date.now() - 32 * 86400000));
        for (const p of pagos) {
            const d = dia(Date.parse(p.pago_em));
            if (d === hoje) totalHoje += p.valor_centavos;
            if (d.startsWith(mes)) totalMes += p.valor_centavos;
        }

        const alugueis = rows.map((a) => ({ ...aluguelView(a), cliente: { nome: a.cliente_nome, celular: a.cliente_celular } }));
        res.json({
            alugueis,
            resumo: {
                hoje_centavos: totalHoje,
                mes_centavos: totalMes,
                ativos: alugueis.filter((a) => a.status === 'ativo').length,
                atrasados: alugueis.filter((a) => a.status === 'ativo' && a.multa_centavos > 0).length,
            },
            teste: Boolean(gateway.teste),
            gateway: gateway.nome,
        });
    });

    // Tela "Recepção ao vivo" (TV/tablet no balcão): fones, quem está com cada um e o que acabou de acontecer
    app.get('/api/admin/recepcao', adminOnly, (req, res) => {
        expirarReservas();
        const primeiroNome = (clienteId) => (db.prepare('SELECT nome FROM fone_clientes WHERE id = ?').get(clienteId)?.nome || '').split(/\s+/)[0];
        const fones = db.prepare('SELECT * FROM fones WHERE ativo = 1 ORDER BY ordem, marca, modelo').all().map((fone) => {
            const oc = ocupacao(fone.id);
            let aluguel = null;
            if (oc) {
                const m = calcularMulta(oc);
                aluguel = {
                    id: oc.id, status: oc.status, inicio: oc.inicio, fim: oc.fim, reservado_ate: oc.reservado_ate, plano_nome: oc.plano_nome,
                    cliente: primeiroNome(oc.cliente_id), multa_centavos: m.multa_centavos, atraso_min: m.atraso_min,
                };
            }
            return { ...foneView(fone), aluguel };
        });
        const nomeFone = (id) => { const x = foneById(id); return x ? `${x.marca} ${x.modelo}` : 'Fone'; };
        const evs = eventos.desde(toInt(req.query.desde, 0)).map((e) => {
            const a = e.aluguel ? aluguelById(e.aluguel) : null;
            return { ...e, fone_nome: nomeFone(e.fone ?? a?.fone_id), cliente: a ? primeiroNome(a.cliente_id) : '' };
        });
        const dia = (ms) => new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ms));
        const hoje = dia(Date.now());
        const hojeCentavos = db.prepare(`SELECT valor_centavos, pago_em FROM fone_pagamentos WHERE status = 'pago' AND pago_em >= ?`)
            .all(iso(Date.now() - 2 * 86400000)).filter((p) => dia(Date.parse(p.pago_em)) === hoje).reduce((t, p) => t + p.valor_centavos, 0);
        res.json({ fones, eventos: evs, seq: eventos.ultimo(), hoje_centavos: hojeCentavos, ...config(), teste: Boolean(gateway.teste), agora: iso() });
    });

    // Como o sistema está ligado (aparece no painel para conferir a configuração)
    app.get('/api/admin/fones-sistema', adminOnly, (req, res) => {
        const appUrl = (process.env.APP_URL || '').replace(/\/$/, '');
        res.json({
            gateway: gateway.nome,
            teste: Boolean(gateway.teste),
            app_url: appUrl || null,
            webhook_url: appUrl ? `${appUrl}/api/fones/webhook` : null,
            webhook_assinado: Boolean(process.env.MP_WEBHOOK_SECRET),
            reserva_min: RESERVA_MIN,
            multa_automatica: gateway.multaAutomatica,
        });
    });

    app.post('/api/admin/fones-alugueis/:id/devolver', adminOnly, async (req, res) => {
        const a = aluguelById(req.params.id);
        if (!a) throw new HttpError(404, 'Aluguel não encontrado');
        res.json(aluguelView(await devolver(a, 'academia')));
    });

    app.post('/api/admin/fones-alugueis/:id/dispensar-multa', adminOnly, (req, res) => {
        const a = aluguelById(req.params.id);
        if (!a || a.multa_status !== 'pendente') throw new HttpError(404, 'Não há multa em aberto nesse aluguel');
        db.prepare(`UPDATE fone_pagamentos SET status = 'expirado' WHERE aluguel_id = ? AND status = 'pendente' AND tipo = 'multa'`).run(a.id);
        db.prepare(`UPDATE fone_alugueis SET multa_status = 'dispensada' WHERE id = ?`).run(a.id);
        res.json(aluguelView(aluguelById(a.id)));
    });

    // Aviso do Mercado Pago: "o pagamento X mudou". Nunca confiamos no corpo do aviso:
    // conferimos a assinatura e perguntamos o status direto à API antes de liberar.
    app.post('/api/fones/webhook', async (req, res) => {
        if (gateway.teste) return res.status(404).json({ message: 'Gateway real não configurado' });
        const tipo = req.query.type || req.query.topic || req.body?.type;
        if (tipo && tipo !== 'payment') return res.sendStatus(200);
        const v = gateway.validarWebhook(req);
        if (!v.ok) return res.status(401).json({ message: 'Assinatura inválida' });
        const p = db.prepare('SELECT * FROM fone_pagamentos WHERE gateway_id = ? AND gateway = ?').get(v.id, gateway.nome);
        if (!p) return res.sendStatus(200); // pagamento de outra coisa na mesma conta
        try {
            aplicarStatusGateway(p, await gateway.consultar(v.id));
            db.prepare('UPDATE fone_pagamentos SET sincronizado_em = ? WHERE id = ?').run(iso(), p.id);
        } catch (err) {
            console.error('Webhook: falha ao consultar', v.id, err.message);
            return res.sendStatus(502); // o Mercado Pago tenta de novo
        }
        res.sendStatus(200);
    });

    // Rede de segurança: a cada minuto confere os pagamentos pendentes (se algum aviso se perdeu)
    if (!gateway.teste) {
        setInterval(async () => {
            const pendentes = db.prepare(`SELECT * FROM fone_pagamentos WHERE status = 'pendente' AND gateway_id IS NOT NULL AND created_at > ? ORDER BY id DESC LIMIT 20`)
                .all(iso(Date.now() - 2 * 3600000));
            for (const p of pendentes) await sincronizar(p);
            expirarReservas();
        }, 60000).unref();
    }
};
