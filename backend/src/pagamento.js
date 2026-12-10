'use strict';
// Gateway de pagamento do aluguel de fones.
//
//   PAGAMENTO=mercadopago  → cobrança real (Pix + cartão) pelo Mercado Pago
//   PAGAMENTO=teste        → Pix fictício confirmado pelo botão "Simular" (padrão sem chave)
//
// Regra de segurança (PCI): o número do cartão NUNCA chega ao servidor.
// O celular entrega o cartão direto ao Mercado Pago (SDK MercadoPago.js) e recebe
// um token de uso único; aqui só passam esse token, a bandeira e os 4 últimos dígitos.
//
// Contrato de cada gateway:
//   criarPix({ valorCentavos, descricao, referencia, pagador, expiraEm }) → { id, copiaCola, expiraEm }
//   cobrarCartao({ token, valorCentavos, descricao, referencia, pagador, cartao }) → { id, status: 'aprovado'|'analise'|'recusado', motivo? }
//   consultar(id) → { status: 'aprovado'|'pendente'|'recusado'|'cancelado'|'estornado', valorCentavos, referencia } | null
//   cancelar(id), estornar(id)
//   salvarCartao({ token, pagador, cartao }) → { ref, bandeira, final } (ref é o que o banco guarda)
//   validarWebhook(req) → { ok, id? }

const crypto = require('crypto');

const centavosParaReais = (c) => Math.round(c) / 100;

// ==================== TESTE ====================
const teste = {
    nome: 'teste',
    teste: true,
    pixMinutos: 15,
    multaAutomatica: true, // no teste o cartão salvo cobra sem CVV
    publico: () => ({ gateway: 'teste' }),

    async criarPix({ valorCentavos, expiraEm }) {
        const id = `pix_teste_${crypto.randomBytes(6).toString('hex')}`;
        const valor = (valorCentavos / 100).toFixed(2);
        const copiaCola = `00020126580014BR.GOV.BCB.PIX0136TESTE-GYMPULSE-${id}5204000053039865406${valor}5802BR5908GYMPULSE6009SAO PAULO62070503***6304TEST`;
        return { id, copiaCola, expiraEm };
    },
    async cobrarCartao({ token }) {
        const t = String(token || '');
        if (!t.startsWith('tok_teste_') && !t.startsWith('ref_teste_')) return { id: null, status: 'recusado', motivo: 'Cartão inválido' };
        return { id: `card_teste_${crypto.randomBytes(6).toString('hex')}`, status: 'aprovado' };
    },
    async consultar() { return null; }, // no teste quem confirma é o botão "Simular"
    async cancelar() {},
    async estornar() {},
    async salvarCartao({ token, cartao }) {
        return { ref: `ref_teste_${String(token).slice(10, 30)}`, bandeira: cartao.bandeira, final: cartao.final };
    },
    validarWebhook() { return { ok: false }; },
};

// ==================== MERCADO PAGO ====================
function criarMercadoPago() {
    const ACCESS_TOKEN = process.env.MP_ACCESS_TOKEN;
    const PUBLIC_KEY = process.env.MP_PUBLIC_KEY;
    const WEBHOOK_SECRET = process.env.MP_WEBHOOK_SECRET || '';
    const API = (process.env.MP_API_URL || 'https://api.mercadopago.com').replace(/\/$/, '');
    const APP_URL = (process.env.APP_URL || '').replace(/\/$/, '');
    if (!ACCESS_TOKEN || !PUBLIC_KEY) {
        console.error('⚠️  PAGAMENTO=mercadopago, mas faltam MP_ACCESS_TOKEN e/ou MP_PUBLIC_KEY no .env. Usando o modo teste.');
        return null;
    }
    if (!APP_URL.startsWith('https://')) console.warn('⚠️  APP_URL sem https: o Mercado Pago não consegue avisar quando o Pix cai (o app confere sozinho a cada poucos segundos).');
    if (!WEBHOOK_SECRET) console.warn('⚠️  MP_WEBHOOK_SECRET vazio: os avisos do Mercado Pago serão conferidos consultando a API.');

    async function mp(method, path, body, idem) {
        const headers = { Authorization: `Bearer ${ACCESS_TOKEN}`, 'Content-Type': 'application/json' };
        if (idem) headers['X-Idempotency-Key'] = idem;
        let res;
        try {
            res = await fetch(API + path, { method, headers, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(20000) });
        } catch (err) {
            throw Object.assign(new Error('Não consegui falar com o Mercado Pago. Tente de novo.'), { status: 502, cause: err });
        }
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
            console.error(`Mercado Pago ${method} ${path} → ${res.status}`, JSON.stringify(data).slice(0, 500));
            throw Object.assign(new Error(traduzErro(data) || 'O Mercado Pago recusou a operação'), { status: res.status >= 500 ? 502 : 402, mp: data });
        }
        return data;
    }

    // Mercado Pago exige data com fuso: 2026-12-10T12:00:00.000-03:00
    const dataMP = (isoStr) => new Date(Date.parse(isoStr) - 3 * 3600000).toISOString().replace('Z', '-03:00');

    function pagadorMP(p) {
        const [first, ...rest] = String(p.nome || '').trim().split(/\s+/);
        return {
            email: p.email,
            first_name: first || 'Cliente',
            last_name: rest.join(' ') || undefined,
            identification: { type: 'CPF', number: p.cpf },
        };
    }

    const notificacao = APP_URL.startsWith('https://') ? `${APP_URL}/api/fones/webhook?source_news=webhooks` : undefined;

    const STATUS = {
        approved: 'aprovado', authorized: 'aprovado',
        pending: 'pendente', in_process: 'pendente', in_mediation: 'pendente',
        rejected: 'recusado', cancelled: 'cancelado', refunded: 'estornado', charged_back: 'estornado',
    };

    async function clienteMP(pagador) {
        const busca = await mp('GET', `/v1/customers/search?email=${encodeURIComponent(pagador.email)}`);
        if (busca.results?.[0]) return busca.results[0].id;
        const novo = await mp('POST', '/v1/customers', pagadorMP(pagador), `cust-${crypto.createHash('sha256').update(pagador.email).digest('hex').slice(0, 32)}`);
        return novo.id;
    }

    return {
        nome: 'mercadopago',
        teste: false,
        pixMinutos: 30, // o Pix do Mercado Pago vale no mínimo 30 min; o fone fica reservado o mesmo tempo
        multaAutomatica: false, // cartão salvo exige o CVV digitado pela pessoa
        publico: () => ({ gateway: 'mercadopago', mp_public_key: PUBLIC_KEY }),

        async criarPix({ valorCentavos, descricao, referencia, pagador, expiraEm }) {
            const r = await mp('POST', '/v1/payments', {
                transaction_amount: centavosParaReais(valorCentavos),
                description: descricao,
                payment_method_id: 'pix',
                external_reference: referencia,
                notification_url: notificacao,
                date_of_expiration: dataMP(expiraEm),
                payer: pagadorMP(pagador),
            }, `pix-${referencia}`);
            const qr = r.point_of_interaction?.transaction_data?.qr_code;
            if (!qr) throw Object.assign(new Error('O Mercado Pago não gerou o Pix. Confira se a conta tem chave Pix cadastrada.'), { status: 502 });
            return { id: String(r.id), copiaCola: qr, expiraEm };
        },

        async cobrarCartao({ token, valorCentavos, descricao, referencia, pagador, cartao }) {
            const r = await mp('POST', '/v1/payments', {
                transaction_amount: centavosParaReais(valorCentavos),
                token,
                description: descricao,
                installments: 1,
                payment_method_id: cartao.metodoId,
                issuer_id: cartao.emissorId || undefined,
                external_reference: referencia,
                notification_url: notificacao,
                statement_descriptor: 'GYMPULSE',
                payer: cartao.clienteMP ? { type: 'customer', id: cartao.clienteMP, email: pagador.email } : pagadorMP(pagador),
            }, `card-${referencia}`);
            const st = STATUS[r.status] || 'pendente';
            if (st === 'aprovado') return { id: String(r.id), status: 'aprovado' };
            if (st === 'pendente') return { id: String(r.id), status: 'analise' };
            return { id: String(r.id), status: 'recusado', motivo: motivoRecusa(r.status_detail) };
        },

        async consultar(id) {
            const r = await mp('GET', `/v1/payments/${encodeURIComponent(id)}`);
            return { status: STATUS[r.status] || 'pendente', valorCentavos: Math.round(Number(r.transaction_amount) * 100), referencia: r.external_reference };
        },

        async cancelar(id) {
            try { await mp('PUT', `/v1/payments/${encodeURIComponent(id)}`, { status: 'cancelled' }); } catch { /* já pago ou expirado */ }
        },

        async estornar(id) {
            await mp('POST', `/v1/payments/${encodeURIComponent(id)}/refunds`, {}, `refund-${id}`);
        },

        /** Guarda o cartão no cliente do Mercado Pago (usando o token do pagamento aprovado). */
        async salvarCartao({ token, pagador }) {
            const cliente = await clienteMP(pagador);
            const card = await mp('POST', `/v1/customers/${cliente}/cards`, { token });
            const ref = JSON.stringify({ c: cliente, k: card.id, m: card.payment_method?.id, i: card.issuer?.id ?? null });
            return { ref, bandeira: card.payment_method?.name || 'Cartão', final: card.last_four_digits };
        },

        /** Confere a assinatura x-signature (HMAC-SHA256 de "id:..;request-id:..;ts:..;"). */
        validarWebhook(req) {
            const id = String(req.query['data.id'] || req.body?.data?.id || '');
            if (!id) return { ok: false };
            if (!WEBHOOK_SECRET) return { ok: true, id, assinado: false };
            const partes = Object.fromEntries(String(req.headers['x-signature'] || '').split(',').map((p) => p.trim().split('=')));
            const { ts, v1 } = partes;
            if (!ts || !v1) return { ok: false };
            const reqId = req.headers['x-request-id'];
            let manifesto = `id:${id.toLowerCase()};`;
            if (reqId) manifesto += `request-id:${reqId};`;
            manifesto += `ts:${ts};`;
            const esperado = crypto.createHmac('sha256', WEBHOOK_SECRET).update(manifesto).digest('hex');
            const ok = esperado.length === v1.length && crypto.timingSafeEqual(Buffer.from(esperado), Buffer.from(v1));
            return { ok, id, assinado: true };
        },
    };
}

/** Lê o cartão salvo guardado no banco (formato do Mercado Pago), ou null. */
function lerCartaoSalvo(ref) {
    try {
        const j = JSON.parse(ref);
        if (j && j.c && j.k) return { clienteMP: j.c, cartaoId: j.k, metodoId: j.m, emissorId: j.i };
    } catch { /* cartão do modo teste */ }
    return null;
}

function traduzErro(data) {
    const causa = data?.cause?.[0];
    const m = String(causa?.description || data?.message || '');
    if (/email/i.test(m)) return 'E-mail não aceito pelo Mercado Pago. Confira e tente de novo.';
    if (/identification|cpf/i.test(m)) return 'CPF não aceito pelo Mercado Pago';
    if (/token/i.test(m)) return 'Os dados do cartão expiraram. Digite de novo.';
    return null;
}

function motivoRecusa(detail) {
    return ({
        cc_rejected_insufficient_amount: 'Saldo ou limite insuficiente',
        cc_rejected_bad_filled_security_code: 'Código de segurança (CVV) errado',
        cc_rejected_bad_filled_date: 'Validade do cartão errada',
        cc_rejected_bad_filled_card_number: 'Número do cartão errado',
        cc_rejected_bad_filled_other: 'Confira os dados do cartão',
        cc_rejected_call_for_authorize: 'O banco pediu autorização: fale com o seu banco e tente de novo',
        cc_rejected_card_disabled: 'Cartão bloqueado ou não ativado',
        cc_rejected_duplicated_payment: 'Pagamento repetido: já existe um igual',
        cc_rejected_high_risk: 'Pagamento recusado por segurança. Use Pix ou outro cartão.',
        cc_rejected_max_attempts: 'Muitas tentativas. Use outro cartão ou Pix.',
        cc_rejected_blacklist: 'Cartão não aceito. Use Pix ou outro cartão.',
    })[detail] || 'Pagamento recusado pelo cartão. Tente Pix ou outro cartão.';
}

const escolhido = process.env.PAGAMENTO || (process.env.MP_ACCESS_TOKEN ? 'mercadopago' : 'teste');
const gateway = (escolhido === 'mercadopago' && criarMercadoPago()) || teste;
gateway.lerCartaoSalvo = lerCartaoSalvo;
console.log(gateway.teste ? '💳 Pagamento: modo TESTE (nada é cobrado)' : '💳 Pagamento: Mercado Pago (cobrança real)');

module.exports = gateway;
