/* Modo demonstração (GitHub Pages ou ?demo): simula o servidor dentro do navegador.
   Mesmas rotas e respostas da API real, com os dados guardados no localStorage deste aparelho.
   App e painel ficam no mesmo endereço, então o que o cliente alugar aparece no painel.
   Nada é cobrado: o Pix é fictício e o cartão de teste é 4111 1111 1111 1111. */
window.DemoAPI = (() => {
    'use strict';

    const ativo = location.hostname.endsWith('github.io') || new URLSearchParams(location.search).has('demo');
    const KEY = 'maisFonesDemo.v1';
    const ADMIN_TOKEN = 'demo-admin';
    const RESERVA_MIN = 15;

    const iso = (ms = Date.now()) => new Date(ms).toISOString();
    const rand = (n = 12) => Array.from(crypto.getRandomValues(new Uint8Array(n)), (b) => b.toString(16).padStart(2, '0')).join('');

    class ApiError extends Error {
        constructor(status, message) { super(message); this.status = status; }
    }

    // ==================== Dados ====================
    function seed() {
        const agora = Date.now();
        return {
            seq: { fone: 3, plano: 3, cliente: 1, aluguel: 2, pag: 2 },
            config: { multa_hora_centavos: 500, tolerancia_min: 10 },
            fones: [
                { id: 1, codigo: 'JBL01', marca: 'JBL', modelo: 'Tune 520BT', descricao: 'Bluetooth, sobre a orelha', foto_url: null, tipo: 'cabeca', cor: '#1f3f8f', modelo3d_url: null, ativo: 1, ordem: 1 },
                { id: 2, codigo: 'JBL02', marca: 'JBL', modelo: 'Wave Buds', descricao: 'Bluetooth, intra-auricular', foto_url: null, tipo: 'ouvido', cor: '#f2f2f0', modelo3d_url: null, ativo: 1, ordem: 2 },
                { id: 3, codigo: 'PHI01', marca: 'Philips', modelo: 'TAH4209', descricao: 'Bluetooth, sobre a orelha', foto_url: null, tipo: 'cabeca', cor: '#18181b', modelo3d_url: null, ativo: 1, ordem: 3 },
            ],
            planos: [
                { id: 1, nome: '1 hora', minutos: 60, preco_centavos: 500, ativo: 1, ordem: 1 },
                { id: 2, nome: 'Semana', minutos: 7 * 1440, preco_centavos: 2500, ativo: 1, ordem: 2 },
                { id: 3, nome: 'Mês', minutos: 30 * 1440, preco_centavos: 8000, ativo: 1, ordem: 3 },
            ],
            // um aluguel de exemplo já em andamento, para o painel não começar vazio
            clientes: [{ id: 1, token: `exemplo-${rand(8)}`, nome: 'Cliente Exemplo', celular: '31999990000', cpf: '52998224725', cartao_token: null, cartao_bandeira: null, cartao_final: null }],
            alugueis: [
                { id: 1, fone_id: 3, cliente_id: 1, plano_nome: 'Semana', minutos: 7 * 1440, valor_centavos: 2500, status: 'ativo', reservado_ate: null, inicio: iso(agora - 2 * 86400000), fim: iso(agora + 5 * 86400000), devolvido_em: null, devolvido_por: null, multa_centavos: 0, multa_status: null, created_at: iso(agora - 2 * 86400000) },
                { id: 2, fone_id: 1, cliente_id: 1, plano_nome: '1 hora', minutos: 60, valor_centavos: 500, status: 'devolvido', reservado_ate: null, inicio: iso(agora - 5 * 3600000), fim: iso(agora - 4 * 3600000), devolvido_em: iso(agora - 4 * 3600000 - 600000), devolvido_por: 'cliente', multa_centavos: 0, multa_status: null, created_at: iso(agora - 5 * 3600000) },
            ],
            pagamentos: [
                { id: 1, aluguel_id: 1, tipo: 'aluguel', metodo: 'pix', valor_centavos: 2500, minutos: null, plano_nome: 'Semana', status: 'pago', pix_copia_cola: null, expira_em: null, created_at: iso(agora - 2 * 86400000), pago_em: iso(agora - 2 * 86400000) },
                { id: 2, aluguel_id: 2, tipo: 'aluguel', metodo: 'cartao', valor_centavos: 500, minutos: null, plano_nome: '1 hora', status: 'pago', pix_copia_cola: null, expira_em: null, created_at: iso(agora - 5 * 3600000), pago_em: iso(agora - 5 * 3600000) },
            ],
        };
    }
    function load() {
        try {
            const d = JSON.parse(localStorage.getItem(KEY));
            if (d && d.fones) return d;
        } catch { /* recria */ }
        const d = seed();
        localStorage.setItem(KEY, JSON.stringify(d));
        return d;
    }
    const save = (d) => {
        try { localStorage.setItem(KEY, JSON.stringify(d)); } catch { throw new ApiError(400, 'Espaço da demonstração cheio neste aparelho. Use arquivos menores.'); }
    };

    // ==================== Regras (iguais às do servidor) ====================
    function expirar(d) {
        const agora = iso();
        d.pagamentos.forEach((p) => { if (p.status === 'pendente' && p.expira_em && p.expira_em < agora) p.status = 'expirado'; });
        d.alugueis.forEach((a) => { if (a.status === 'aguardando' && a.reservado_ate < agora) a.status = 'cancelado'; });
    }
    function calcularMulta(d, a, ate = Date.now()) {
        if (!a.fim) return { atraso_min: 0, multa_centavos: 0 };
        const atraso = Math.floor((ate - Date.parse(a.fim)) / 60000);
        if (atraso <= d.config.tolerancia_min) return { atraso_min: Math.max(atraso, 0), multa_centavos: 0 };
        return { atraso_min: atraso, multa_centavos: Math.ceil(atraso / 60) * d.config.multa_hora_centavos };
    }
    const ocupacao = (d, foneId) => d.alugueis.filter((a) => a.fone_id === foneId && (a.status === 'ativo' || (a.status === 'aguardando' && a.reservado_ate > iso())))
        .sort((x, y) => y.id - x.id)[0] || null;
    const foneView = (d, f) => {
        const oc = ocupacao(d, f.id);
        return { ...f, disponivel: Boolean(f.ativo) && !oc, livre_em: oc?.status === 'ativo' ? oc.fim : null };
    };
    const pagView = (p) => p && ({
        id: p.id, tipo: p.tipo, metodo: p.metodo, valor_centavos: p.valor_centavos, plano_nome: p.plano_nome, status: p.status,
        pix_copia_cola: p.status === 'pendente' ? p.pix_copia_cola : null, expira_em: p.expira_em, created_at: p.created_at, pago_em: p.pago_em,
    });
    function aluguelView(d, a) {
        const f = d.fones.find((x) => x.id === a.fone_id);
        const pend = d.pagamentos.filter((p) => p.aluguel_id === a.id && p.status === 'pendente').sort((x, y) => y.id - x.id)[0];
        const agora = a.status === 'ativo' ? calcularMulta(d, a) : { atraso_min: 0, multa_centavos: 0 };
        return {
            id: a.id, status: a.status, plano_nome: a.plano_nome, minutos: a.minutos, valor_centavos: a.valor_centavos,
            reservado_ate: a.reservado_ate, inicio: a.inicio, fim: a.fim, devolvido_em: a.devolvido_em, devolvido_por: a.devolvido_por,
            multa_centavos: a.status === 'ativo' ? agora.multa_centavos : a.multa_centavos, multa_status: a.multa_status,
            atraso_min: agora.atraso_min, created_at: a.created_at,
            fone: f ? { id: f.id, codigo: f.codigo, marca: f.marca, modelo: f.modelo, foto_url: f.foto_url, tipo: f.tipo, cor: f.cor, modelo3d_url: f.modelo3d_url } : null,
            pagamento_pendente: pagView(pend),
        };
    }
    const clienteView = (c) => ({ nome: c.nome, celular: c.celular, cpf: c.cpf, cartao: c.cartao_token ? { bandeira: c.cartao_bandeira, final: c.cartao_final } : null });

    function evento(d, e) {
        d.eventos ||= [];
        d.evSeq = (d.evSeq || 0) + 1;
        d.eventos.push({ ...e, seq: d.evSeq, em: iso() });
        if (d.eventos.length > 50) d.eventos.shift();
    }
    function confirmar(d, p) {
        if (p.status === 'pago') return;
        p.status = 'pago';
        p.pago_em = iso();
        const a = d.alugueis.find((x) => x.id === p.aluguel_id);
        if (p.tipo === 'aluguel' && (a.status === 'aguardando' || a.status === 'cancelado')) {
            a.status = 'ativo';
            a.inicio = iso();
            a.fim = iso(Date.now() + a.minutos * 60000);
            a.reservado_ate = null;
        } else if (p.tipo === 'renovacao' && a.status === 'ativo') {
            a.fim = iso(Date.parse(a.fim) + p.minutos * 60000);
            a.minutos += p.minutos;
            a.valor_centavos += p.valor_centavos;
        } else if (p.tipo === 'multa') {
            a.multa_status = 'paga';
        }
        evento(d, { tipo: 'pago', aluguel: a.id, pagamento: p.id, pagamento_tipo: p.tipo, valor_centavos: p.valor_centavos, fone: a.fone_id });
    }
    function cobrar(d, { a, tipo, metodo, valor, minutos = null, planoNome = null, cartaoToken = null }) {
        const p = { id: ++d.seq.pag, aluguel_id: a.id, tipo, metodo, valor_centavos: valor, minutos, plano_nome: planoNome, status: 'pendente', pix_copia_cola: null, expira_em: null, created_at: iso(), pago_em: null };
        d.pagamentos.push(p);
        if (metodo === 'pix') {
            p.pix_copia_cola = `00020126580014BR.GOV.BCB.PIX0136DEMO-MAISFONES-${rand(6)}52040000530398654${String((valor / 100).toFixed(2)).padStart(6, '0')}5802BR5908GYMPULSE6009SAO PAULO62070503***6304DEMO`;
            p.expira_em = iso(Date.now() + RESERVA_MIN * 60000);
        } else {
            if (!String(cartaoToken || '').startsWith('tok_teste_')) { p.status = 'recusado'; return { p, recusado: 'Cartão inválido' }; }
            confirmar(d, p);
        }
        return { p };
    }
    function cartaoDoPedido(b, c) {
        if (b.cartao?.token) return { token: b.cartao.token, bandeira: b.cartao.bandeira || 'Cartão', final: String(b.cartao.final || '').slice(-4), salvar: Boolean(b.cartao.salvar) };
        if (c?.cartao_token) return { token: c.cartao_token, salvo: true };
        throw new ApiError(400, 'Informe os dados do cartão');
    }
    function salvarCartao(c, cartao) {
        if (cartao?.salvar && !cartao.salvo) Object.assign(c, { cartao_token: cartao.token, cartao_bandeira: cartao.bandeira, cartao_final: cartao.final });
    }
    function devolver(d, a, por) {
        if (a.status !== 'ativo') throw new ApiError(409, 'Esse aluguel não está em andamento');
        const { multa_centavos } = calcularMulta(d, a);
        Object.assign(a, { status: 'devolvido', devolvido_em: iso(), devolvido_por: por, multa_centavos, multa_status: multa_centavos > 0 ? 'pendente' : null });
        evento(d, { tipo: 'devolvido', aluguel: a.id, fone: a.fone_id, por });
        d.pagamentos.forEach((p) => { if (p.aluguel_id === a.id && p.status === 'pendente' && p.tipo === 'renovacao') p.status = 'expirado'; });
        const c = d.clientes.find((x) => x.id === a.cliente_id);
        if (multa_centavos > 0 && c?.cartao_token) cobrar(d, { a, tipo: 'multa', metodo: 'cartao', valor: multa_centavos, cartaoToken: c.cartao_token });
    }
    function cpfValido(v) {
        const s = String(v || '').replace(/\D/g, '');
        if (s.length !== 11 || /^(\d)\1{10}$/.test(s)) return null;
        for (const len of [9, 10]) {
            let sum = 0;
            for (let i = 0; i < len; i++) sum += Number(s[i]) * (len + 1 - i);
            if (((sum * 10) % 11) % 10 !== Number(s[len])) return null;
        }
        return s;
    }
    function telefone(v) {
        let s = String(v || '').replace(/\D/g, '');
        if ((s.length === 12 || s.length === 13) && s.startsWith('55')) s = s.slice(2);
        return s.length === 10 || s.length === 11 ? s : null;
    }
    const metodoDe = (b) => (b?.metodo === 'cartao' ? 'cartao' : 'pix');

    // ==================== Rotas ====================
    function rotear(method, path, b, h) {
        const d = load();
        expirar(d);
        const cliente = () => d.clientes.find((c) => c.token && c.token === h['x-cliente']) || null;
        const exigirCliente = () => { const c = cliente(); if (!c) throw new ApiError(401, 'Não encontramos seu cadastro neste celular'); return c; };
        const meuAluguel = (id) => {
            const c = exigirCliente();
            const a = d.alugueis.find((x) => x.id === Number(id));
            if (!a || a.cliente_id !== c.id) throw new ApiError(404, 'Aluguel não encontrado');
            return { c, a };
        };
        const admin = () => { if (h.authorization !== `Bearer ${ADMIN_TOKEN}`) throw new ApiError(401, 'Faça login para continuar'); };
        let m;
        const R = (verbo, re) => method === verbo && (m = path.match(re));
        const fim = (out) => { save(d); return out; };

        // ----- app do cliente -----
        if (R('GET', /^\/api\/fones\/catalogo$/)) {
            return fim({
                fones: d.fones.filter((f) => f.ativo).sort((x, y) => x.ordem - y.ordem).map((f) => foneView(d, f)),
                planos: d.planos.filter((p) => p.ativo).sort((x, y) => x.ordem - y.ordem).map(({ id, nome, minutos, preco_centavos }) => ({ id, nome, minutos, preco_centavos })),
                ...d.config, teste: true, demo: true, gateway: 'teste', multa_automatica: true, exige_email: false, reserva_min: RESERVA_MIN,
            });
        }
        if (R('GET', /^\/api\/fones\/eu$/)) {
            const c = exigirCliente();
            const lista = d.alugueis.filter((a) => a.cliente_id === c.id && a.status !== 'cancelado')
                .sort((x, y) => (y.status === 'ativo') - (x.status === 'ativo') || (y.status === 'aguardando') - (x.status === 'aguardando') || y.id - x.id).slice(0, 15);
            return fim({ cliente: clienteView(c), alugueis: lista.map((a) => aluguelView(d, a)) });
        }
        if (R('DELETE', /^\/api\/fones\/eu\/cartao$/)) {
            Object.assign(exigirCliente(), { cartao_token: null, cartao_bandeira: null, cartao_final: null });
            return fim({ message: 'Cartão removido' });
        }
        if (R('POST', /^\/api\/fones\/alugar$/)) {
            const f = d.fones.find((x) => x.id === Number(b.fone_id) && x.ativo);
            if (!f) throw new ApiError(404, 'Fone não encontrado');
            const plano = d.planos.find((p) => p.id === Number(b.plano_id) && p.ativo);
            if (!plano) throw new ApiError(400, 'Escolha um plano');
            const nome = String(b.nome || '').trim();
            if (nome.length < 3) throw new ApiError(400, 'Informe seu nome');
            const celular = telefone(b.celular);
            if (!celular) throw new ApiError(400, 'Celular inválido (DDD + número)');
            const cpf = cpfValido(b.cpf);
            if (!cpf) throw new ApiError(400, 'CPF inválido');
            let c = cliente();
            if (c && d.alugueis.some((a) => a.cliente_id === c.id && a.multa_status === 'pendente')) throw new ApiError(409, 'Você tem uma multa de atraso em aberto. Pague antes de alugar de novo.');
            const metodo = metodoDe(b);
            const cartao = metodo === 'cartao' ? cartaoDoPedido(b, c) : null;
            const oc = ocupacao(d, f.id);
            if (oc) {
                if (!(c && oc.cliente_id === c.id && oc.status === 'aguardando')) throw new ApiError(409, 'Esse fone acabou de ser alugado. Escolha outro.');
                oc.status = 'cancelado';
            }
            let token = null;
            if (!c) {
                token = rand(24);
                c = { id: ++d.seq.cliente, token, nome, celular, cpf, cartao_token: null, cartao_bandeira: null, cartao_final: null };
                d.clientes.push(c);
            } else Object.assign(c, { nome, celular, cpf });
            const a = { id: ++d.seq.aluguel, fone_id: f.id, cliente_id: c.id, plano_nome: plano.nome, minutos: plano.minutos, valor_centavos: plano.preco_centavos, status: 'aguardando', reservado_ate: iso(Date.now() + RESERVA_MIN * 60000), inicio: null, fim: null, devolvido_em: null, devolvido_por: null, multa_centavos: 0, multa_status: null, created_at: iso() };
            d.alugueis.push(a);
            const r = cobrar(d, { a, tipo: 'aluguel', metodo, valor: plano.preco_centavos, planoNome: plano.nome, cartaoToken: cartao?.token });
            if (r.recusado) { a.status = 'cancelado'; save(d); const e = new ApiError(402, r.recusado); e.data = { token }; throw e; }
            salvarCartao(c, cartao);
            return fim({ token, aluguel: aluguelView(d, a), pagamento: pagView(r.p) });
        }
        if (R('POST', /^\/api\/fones\/alugueis\/(\d+)\/renovar$/)) {
            const { c, a } = meuAluguel(m[1]);
            if (a.status !== 'ativo') throw new ApiError(409, 'Só dá para renovar um aluguel em andamento');
            const plano = d.planos.find((p) => p.id === Number(b.plano_id) && p.ativo);
            if (!plano) throw new ApiError(400, 'Escolha um plano');
            const metodo = metodoDe(b);
            const cartao = metodo === 'cartao' ? cartaoDoPedido(b, c) : null;
            const r = cobrar(d, { a, tipo: 'renovacao', metodo, valor: plano.preco_centavos, minutos: plano.minutos, planoNome: plano.nome, cartaoToken: cartao?.token });
            if (r.recusado) throw new ApiError(402, r.recusado);
            salvarCartao(c, cartao);
            return fim({ aluguel: aluguelView(d, a), pagamento: pagView(r.p) });
        }
        if (R('POST', /^\/api\/fones\/alugueis\/(\d+)\/devolver$/)) {
            const { a } = meuAluguel(m[1]);
            devolver(d, a, 'cliente');
            return fim({ aluguel: aluguelView(d, a) });
        }
        if (R('POST', /^\/api\/fones\/alugueis\/(\d+)\/pagar-multa$/)) {
            const { c, a } = meuAluguel(m[1]);
            if (a.multa_status !== 'pendente') throw new ApiError(409, 'Não há multa em aberto nesse aluguel');
            const metodo = metodoDe(b);
            const cartao = metodo === 'cartao' ? cartaoDoPedido(b, c) : null;
            const r = cobrar(d, { a, tipo: 'multa', metodo, valor: a.multa_centavos, cartaoToken: cartao?.token });
            if (r.recusado) throw new ApiError(402, r.recusado);
            salvarCartao(c, cartao);
            return fim({ aluguel: aluguelView(d, a), pagamento: pagView(r.p) });
        }
        if (R('POST', /^\/api\/fones\/alugueis\/(\d+)\/cancelar$/)) {
            const { a } = meuAluguel(m[1]);
            if (a.status !== 'aguardando') throw new ApiError(409, 'Esse aluguel não pode mais ser cancelado');
            a.status = 'cancelado';
            d.pagamentos.forEach((p) => { if (p.aluguel_id === a.id && p.status === 'pendente') p.status = 'expirado'; });
            return fim({ message: 'Cancelado' });
        }
        if (R('GET', /^\/api\/fones\/pagamentos\/(\d+)$/) || R('POST', /^\/api\/fones\/pagamentos\/(\d+)\/simular$/)) {
            const c = exigirCliente();
            const p = d.pagamentos.find((x) => x.id === Number(m[1]));
            const a = p && d.alugueis.find((x) => x.id === p.aluguel_id);
            if (!a || a.cliente_id !== c.id) throw new ApiError(404, 'Pagamento não encontrado');
            if (method === 'POST') {
                if (p.status !== 'pendente') throw new ApiError(409, 'Esse Pix não está mais aguardando pagamento');
                confirmar(d, p);
            }
            return fim({ pagamento: pagView(p), aluguel: aluguelView(d, a) });
        }

        // ----- painel -----
        if (R('POST', /^\/api\/auth\/login$/)) {
            if (!String(b.username || '').trim() || !b.password) throw new ApiError(401, 'Usuário ou senha inválidos');
            return fim({ token: ADMIN_TOKEN, user: { id: 1, username: String(b.username).trim() } });
        }
        if (R('GET', /^\/api\/auth\/me$/)) { admin(); return fim({ user: { id: 1, username: 'admin' } }); }
        if (R('PUT', /^\/api\/auth\/password$/)) { admin(); return fim({ message: 'Senha alterada! (demonstração)' }); }

        if (path.startsWith('/api/admin/')) admin();
        if (R('GET', /^\/api\/admin\/fones$/)) return fim(d.fones.slice().sort((x, y) => x.ordem - y.ordem).map((f) => foneView(d, f)));
        if (R('POST', /^\/api\/admin\/fones$/) || R('PUT', /^\/api\/admin\/fones\/(\d+)$/)) {
            const atual = m[1] ? d.fones.find((x) => x.id === Number(m[1])) : {};
            if (!atual) throw new ApiError(404, 'Fone não encontrado');
            const codigo = String(b.codigo ?? atual.codigo ?? '').trim().toUpperCase().replace(/[^A-Z0-9-]/g, '');
            if (codigo.length < 2) throw new ApiError(400, 'Código do fone: 2 a 20 letras/números (ex.: JBL01)');
            if (d.fones.some((x) => x.codigo === codigo && x.id !== atual.id)) throw new ApiError(409, 'Já existe um fone com esse código');
            const v = {
                codigo,
                marca: b.marca !== undefined ? String(b.marca).trim() : atual.marca,
                modelo: b.modelo !== undefined ? String(b.modelo).trim() : atual.modelo,
                descricao: b.descricao !== undefined ? String(b.descricao).trim() || null : atual.descricao ?? null,
                tipo: b.tipo !== undefined ? (b.tipo === 'ouvido' ? 'ouvido' : 'cabeca') : atual.tipo ?? 'cabeca',
                cor: b.cor !== undefined && /^#[0-9a-f]{6}$/i.test(b.cor) ? b.cor.toLowerCase() : atual.cor ?? '#1a1a1e',
                ativo: b.ativo !== undefined ? (String(b.ativo) === '1' || b.ativo === 1 || b.ativo === true ? 1 : 0) : atual.ativo ?? 1,
                ordem: b.ordem !== undefined ? Number(b.ordem) || 0 : atual.ordem ?? 0,
                foto_url: b.removerFoto === '1' ? null : b.foto ?? atual.foto_url ?? null,
                modelo3d_url: b.removerModelo3d === '1' ? null : b.modelo3d ?? atual.modelo3d_url ?? null,
            };
            if (!v.marca || !v.modelo) throw new ApiError(400, 'Informe marca e modelo');
            if (m[1]) { Object.assign(atual, v); return fim(foneView(d, atual)); }
            const novo = { id: ++d.seq.fone, ...v };
            d.fones.push(novo);
            return fim(foneView(d, novo));
        }
        if (R('DELETE', /^\/api\/admin\/fones\/(\d+)$/)) {
            const f = d.fones.find((x) => x.id === Number(m[1]));
            if (!f) throw new ApiError(404, 'Fone não encontrado');
            if (d.alugueis.some((a) => a.fone_id === f.id)) { f.ativo = 0; return fim({ message: 'O fone tem aluguéis no histórico, então foi só desativado' }); }
            d.fones = d.fones.filter((x) => x !== f);
            return fim({ message: 'Fone removido' });
        }
        if (R('GET', /^\/api\/admin\/fones-planos$/)) return fim(d.planos.slice().sort((x, y) => x.ordem - y.ordem));
        if (R('POST', /^\/api\/admin\/fones-planos$/) || R('PUT', /^\/api\/admin\/fones-planos\/(\d+)$/)) {
            const atual = m[1] ? d.planos.find((x) => x.id === Number(m[1])) : {};
            if (!atual) throw new ApiError(404, 'Plano não encontrado');
            const nome = String(b.nome ?? atual.nome ?? '').trim();
            const minutos = Number(b.minutos ?? atual.minutos);
            const preco = Number(b.preco_centavos ?? atual.preco_centavos);
            if (!nome) throw new ApiError(400, 'Informe o nome do plano');
            if (!(minutos >= 1)) throw new ApiError(400, 'Duração inválida');
            if (!(preco >= 100)) throw new ApiError(400, 'Preço mínimo: R$ 1,00');
            const v = { nome, minutos, preco_centavos: preco, ativo: 1, ordem: Number(b.ordem ?? atual.ordem ?? 0) };
            if (m[1]) { Object.assign(atual, v); return fim(atual); }
            const novo = { id: ++d.seq.plano, ...v };
            d.planos.push(novo);
            return fim(novo);
        }
        if (R('DELETE', /^\/api\/admin\/fones-planos\/(\d+)$/)) {
            d.planos = d.planos.filter((p) => p.id !== Number(m[1]));
            return fim({ message: 'Plano removido' });
        }
        if (R('GET', /^\/api\/admin\/fones-config$/)) return fim({ ...d.config });
        if (R('PUT', /^\/api\/admin\/fones-config$/)) {
            const multa = Number(b.multa_hora_centavos);
            const tol = Number(b.tolerancia_min);
            if (!(multa >= 0) || !(tol >= 0 && tol <= 600)) throw new ApiError(400, 'Valores inválidos');
            d.config = { multa_hora_centavos: multa, tolerancia_min: tol };
            return fim({ ...d.config });
        }
        if (R('GET', /^\/api\/admin\/fones-alugueis$/)) {
            const recentes = new Set(d.alugueis.filter((a) => a.status === 'devolvido').sort((x, y) => (y.devolvido_em > x.devolvido_em ? 1 : -1)).slice(0, 30).map((a) => a.id));
            const linhas = d.alugueis.filter((a) => a.status === 'ativo' || a.status === 'aguardando' || a.multa_status === 'pendente' || recentes.has(a.id))
                .sort((x, y) => (y.status === 'ativo') - (x.status === 'ativo') || (y.status === 'aguardando') - (x.status === 'aguardando') || ((y.devolvido_em || y.created_at) > (x.devolvido_em || x.created_at) ? 1 : -1));
            const alugueis = linhas.map((a) => {
                const c = d.clientes.find((x) => x.id === a.cliente_id);
                return { ...aluguelView(d, a), cliente: { nome: c?.nome, celular: c?.celular } };
            });
            const hoje = new Date().toDateString();
            const mes = `${new Date().getFullYear()}-${new Date().getMonth()}`;
            let hojeC = 0;
            let mesC = 0;
            d.pagamentos.filter((p) => p.status === 'pago').forEach((p) => {
                const dt = new Date(p.pago_em);
                if (dt.toDateString() === hoje) hojeC += p.valor_centavos;
                if (`${dt.getFullYear()}-${dt.getMonth()}` === mes) mesC += p.valor_centavos;
            });
            return fim({
                alugueis,
                resumo: { hoje_centavos: hojeC, mes_centavos: mesC, ativos: alugueis.filter((a) => a.status === 'ativo').length, atrasados: alugueis.filter((a) => a.status === 'ativo' && a.multa_centavos > 0).length },
                teste: true, demo: true,
            });
        }
        if (R('POST', /^\/api\/admin\/fones-alugueis\/(\d+)\/devolver$/)) {
            const a = d.alugueis.find((x) => x.id === Number(m[1]));
            if (!a) throw new ApiError(404, 'Aluguel não encontrado');
            devolver(d, a, 'academia');
            return fim(aluguelView(d, a));
        }
        if (R('POST', /^\/api\/admin\/fones-alugueis\/(\d+)\/dispensar-multa$/)) {
            const a = d.alugueis.find((x) => x.id === Number(m[1]));
            if (!a || a.multa_status !== 'pendente') throw new ApiError(404, 'Não há multa em aberto nesse aluguel');
            a.multa_status = 'dispensada';
            d.pagamentos.forEach((p) => { if (p.aluguel_id === a.id && p.status === 'pendente' && p.tipo === 'multa') p.status = 'expirado'; });
            return fim(aluguelView(d, a));
        }
        if (R('GET', /^\/api\/admin\/recepcao/)) {
            const desde = Number(new URLSearchParams(path.split('?')[1] || '').get('desde')) || 0;
            const primeiro = (cid) => (d.clientes.find((c) => c.id === cid)?.nome || '').split(/\s+/)[0];
            const fones = d.fones.filter((x) => x.ativo).sort((x, y) => x.ordem - y.ordem).map((fone) => {
                const oc = ocupacao(d, fone.id);
                const m = oc ? calcularMulta(d, oc) : null;
                return {
                    ...foneView(d, fone),
                    aluguel: oc ? { id: oc.id, status: oc.status, inicio: oc.inicio, fim: oc.fim, reservado_ate: oc.reservado_ate, plano_nome: oc.plano_nome, cliente: primeiro(oc.cliente_id), multa_centavos: m.multa_centavos, atraso_min: m.atraso_min } : null,
                };
            });
            const nomeFone = (id) => { const x = d.fones.find((y) => y.id === id); return x ? `${x.marca} ${x.modelo}` : 'Fone'; };
            const eventos = (d.eventos || []).filter((e) => e.seq > desde).map((e) => {
                const a = d.alugueis.find((x) => x.id === e.aluguel);
                return { ...e, fone_nome: nomeFone(e.fone), cliente: a ? primeiro(a.cliente_id) : '' };
            });
            const hoje = new Date().toDateString();
            const hojeC = d.pagamentos.filter((p) => p.status === 'pago' && new Date(p.pago_em).toDateString() === hoje).reduce((t, p) => t + p.valor_centavos, 0);
            return fim({ fones, eventos, seq: d.evSeq || 0, hoje_centavos: hojeC, ...d.config, teste: true, agora: iso() });
        }
        if (R('GET', /^\/api\/app$/)) return fim({ app_url: null }); // demo: os QRs usam o endereço da própria página
        if (R('GET', /^\/api\/admin\/fones-sistema$/)) {
            return fim({ gateway: 'teste', teste: true, app_url: null, webhook_url: null, webhook_assinado: false, reserva_min: RESERVA_MIN, multa_automatica: true, demo: true });
        }
        throw new ApiError(404, 'Rota da API não encontrada');
    }

    /** FormData do painel vira objeto; foto e modelo 3D viram data URL (ficam neste aparelho). */
    async function corpo(body) {
        if (!(body instanceof FormData)) return body || {};
        const out = {};
        for (const [k, v] of body.entries()) {
            if (v instanceof File) {
                if (v.size > 3 * 1024 * 1024) throw new ApiError(400, 'Na demonstração, envie arquivos de até 3 MB');
                out[k] = await new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsDataURL(v); });
            } else out[k] = v;
        }
        return out;
    }

    /** Mesma interface do fetch da API: devolve os dados ou lança erro com status e data. */
    async function call(method, path, body, headers = {}) {
        await new Promise((r) => setTimeout(r, 180)); // parece rede de verdade
        const h = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
        const b = await corpo(body);
        try {
            return JSON.parse(JSON.stringify(rotear(method, path, b, h)));
        } catch (err) {
            if (err instanceof ApiError) {
                const e = new Error(err.message);
                e.status = err.status;
                e.data = { message: err.message, ...(err.data || {}) };
                throw e;
            }
            throw err;
        }
    }

    function resetar() { localStorage.removeItem(KEY); }

    return { ativo, call, resetar };
})();

// Faixa "Demonstração" com atalhos para o app, o painel e para recomeçar do zero
if (window.DemoAPI.ativo) {
    document.addEventListener('DOMContentLoaded', () => {
        const noPainel = location.pathname.includes('/admin');
        const raiz = noPainel ? '../' : './';
        const el = document.createElement('div');
        el.style.cssText = 'position:fixed;left:50%;bottom:10px;transform:translateX(-50%);z-index:9999;display:flex;gap:.6rem;align-items:center;'
            + 'padding:.35rem .8rem;border-radius:999px;background:rgba(12,12,14,.88);border:1px solid #FACC15;color:#f5f5f5;'
            + 'font:600 12px/1.2 system-ui,sans-serif;box-shadow:0 6px 20px rgba(0,0,0,.5);backdrop-filter:blur(6px);white-space:nowrap';
        const a = 'color:#FACC15;text-decoration:none';
        el.innerHTML = `<span>🧪 DEMONSTRAÇÃO</span>`
            + (noPainel ? `<a style="${a}" href="${raiz}?demo">App</a>` : `<a style="${a}" href="${raiz}admin/?demo">Painel</a>`)
            + `<a style="${a}" href="#" id="demoReset">Recomeçar</a>`;
        document.body.appendChild(el);
        document.body.style.paddingBottom = '56px';
        el.querySelector('#demoReset').addEventListener('click', (e) => {
            e.preventDefault();
            if (!confirm('Apagar os dados da demonstração e começar do zero?')) return;
            window.DemoAPI.resetar();
            try { localStorage.removeItem('maisFonesToken'); localStorage.removeItem('maisFonesAdmin'); } catch { /* ok */ }
            location.href = raiz + (location.search.includes('demo') ? '?demo' : '');
        });
    });
}
