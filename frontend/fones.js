/* GymPulse · Aluguel de fones (PWA)
   Telas (pelo #hash):
     #/              lista de fones + "seu aluguel"
     #/fone/<id>     escolher plano, dados e pagamento
     #/pagar/<id>    Pix aguardando pagamento (libera sozinho quando cai)
     #/aluguel/<id>  cronômetro, renovar, devolver, pagar multa
   O QR colado em cada fone abre /?f=<CÓDIGO> e cai direto no fone. */
(() => {
    'use strict';

    const $ = (sel, el = document) => el.querySelector(sel);
    const $$ = (sel, el = document) => [...el.querySelectorAll(sel)];
    const root = $('#root');
    const API = new URL('/api/', location.href);
    const TOKEN_KEY = 'maisFonesToken';

    const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
    const money = (c) => (c / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
    const digits = (v) => String(v || '').replace(/\D/g, '');
    const pad = (n) => String(n).padStart(2, '0');

    function duracao(min) {
        if (min % 1440 === 0) { const d = min / 1440; return d === 1 ? '1 dia' : `${d} dias`; }
        if (min % 60 === 0) { const h = min / 60; return h === 1 ? '1 hora' : `${h} horas`; }
        return `${min} min`;
    }
    function quando(isoStr) {
        const d = new Date(isoStr);
        const hoje = new Date();
        const amanha = new Date(Date.now() + 86400000);
        const hora = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
        if (d.toDateString() === hoje.toDateString()) return `hoje às ${hora}`;
        if (d.toDateString() === amanha.toDateString()) return `amanhã às ${hora}`;
        return `${d.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' })} às ${hora}`;
    }
    /** Tempo restante (ou de atraso) em texto curto. */
    function relogio(ms) {
        const s = Math.floor(Math.abs(ms) / 1000);
        const d = Math.floor(s / 86400);
        const h = Math.floor((s % 86400) / 3600);
        const m = Math.floor((s % 3600) / 60);
        if (d > 0) return `${d}d ${pad(h)}h${pad(m)}`;
        return `${pad(h)}:${pad(m)}:${pad(s % 60)}`;
    }

    // ==================== API ====================
    const getToken = () => { try { return localStorage.getItem(TOKEN_KEY); } catch { return null; } };
    const setToken = (t) => { try { localStorage.setItem(TOKEN_KEY, t); } catch { /* modo privado */ } };

    async function api(path, { method = 'GET', body } = {}) {
        const headers = {};
        const token = getToken();
        if (token) headers['X-Cliente'] = token;
        if (window.DemoAPI?.ativo) return window.DemoAPI.call(method, '/api/' + path, body, headers);
        if (body) headers['Content-Type'] = 'application/json';
        let res;
        try {
            res = await fetch(new URL(path, API), { method, headers, body: body ? JSON.stringify(body) : undefined });
        } catch {
            throw new Error('Sem conexão. Verifique a internet.');
        }
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
            const err = new Error(data.message || `Erro ${res.status}`);
            err.status = res.status;
            err.data = data;
            throw err;
        }
        return data;
    }

    // ==================== UI básica ====================
    function toast(msg, type = '') {
        const el = document.createElement('div');
        el.className = `toast ${type}`;
        el.textContent = msg;
        $('#toasts').appendChild(el);
        setTimeout(() => el.remove(), type === 'error' ? 6000 : 3500);
    }

    async function busy(btn, label, fn) {
        const original = btn.innerHTML;
        btn.disabled = true;
        btn.textContent = label;
        try {
            await fn();
        } catch (err) {
            toast(err.message, 'error');
        } finally {
            if (btn.isConnected) { btn.disabled = false; btn.innerHTML = original; }
        }
    }

    function openSheet(html) {
        $('#sheet').innerHTML = html;
        $('#sheet').hidden = false;
        $('#sheetBackdrop').hidden = false;
        document.body.style.overflow = 'hidden';
        return $('#sheet');
    }
    function closeSheet() {
        $('#sheet').hidden = true;
        $('#sheetBackdrop').hidden = true;
        $('#sheet').innerHTML = '';
        document.body.style.overflow = '';
    }
    $('#sheetBackdrop').addEventListener('click', closeSheet);

    const ICON_FONE = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><path d="M4 15v-3a8 8 0 0 1 16 0v3"/><rect x="2.5" y="14" width="5" height="7" rx="2"/><rect x="16.5" y="14" width="5" height="7" rx="2"/></svg>';
    const ICON_PIX = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><path d="M12 2.5 21.5 12 12 21.5 2.5 12z"/><path d="M7.5 9.5h2l2.5 2.5 2.5-2.5h2M7.5 14.5h2l2.5-2.5M16.5 14.5h-2L12 12"/></svg>';
    const ICON_CARD = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="2.5" y="5" width="19" height="14" rx="2"/><path d="M2.5 10h19M6 15h4"/></svg>';
    const ICON_QR = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><path d="M14 14h3v3M21 14v.01M17 21h4v-4M14 18v3"/></svg>';
    const ICON_BOLT = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M13 2 4 14h7l-1 8 9-12h-7z"/></svg>';
    const ICON_PULSE = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2 12h4l2-5 4 11 2.5-7 1.5 2.5H22"/></svg>';
    // Ilustração do fone (gradientes definidos uma vez no index.html)
    const ART_FONE = `<svg class="art" viewBox="0 0 120 120" aria-hidden="true">
        <ellipse cx="60" cy="108" rx="34" ry="5" fill="#000" opacity=".55"/>
        <path d="M22 70V58a38 38 0 0 1 76 0v12" fill="none" stroke="url(#gMetal)" stroke-width="7" stroke-linecap="round"/>
        <path d="M28 60a32 32 0 0 1 64 0" fill="none" stroke="#2a1d14" stroke-width="2" opacity=".7"/>
        <rect x="12" y="62" width="26" height="38" rx="11" fill="url(#gShell)" stroke="url(#gMetal)" stroke-width="2"/>
        <rect x="82" y="62" width="26" height="38" rx="11" fill="url(#gShell)" stroke="url(#gMetal)" stroke-width="2"/>
        <rect x="31" y="66" width="9" height="30" rx="4.5" fill="url(#gBlood)"/>
        <rect x="80" y="66" width="9" height="30" rx="4.5" fill="url(#gBlood)"/>
        <path d="M18 72v18M102 72v18" stroke="#F3DCA6" stroke-width="2" stroke-linecap="round" opacity=".55"/>
        <circle cx="25" cy="81" r="3" fill="#FACC15"/><circle cx="95" cy="81" r="3" fill="#FACC15"/>
    </svg>`;
    // estojo + fones (tipo AirPods), para quando o 3D ainda não carregou
    const ART_OUVIDO = `<svg class="art" viewBox="0 0 120 120" aria-hidden="true">
        <ellipse cx="60" cy="108" rx="34" ry="5" fill="#000" opacity=".55"/>
        <rect x="26" y="62" width="68" height="40" rx="16" fill="url(#gShell)" stroke="url(#gMetal)" stroke-width="2"/>
        <path d="M36 64h48" stroke="url(#gMetal)" stroke-width="2"/>
        <circle cx="60" cy="84" r="2.5" fill="#3FCF7E"/>
        <circle cx="42" cy="34" r="9" fill="url(#gShell)" stroke="url(#gMetal)" stroke-width="2"/><rect x="39" y="38" width="6" height="18" rx="3" fill="url(#gShell)" stroke="url(#gMetal)" stroke-width="1.5"/>
        <circle cx="78" cy="34" r="9" fill="url(#gShell)" stroke="url(#gMetal)" stroke-width="2"/><rect x="75" y="38" width="6" height="18" rx="3" fill="url(#gShell)" stroke="url(#gMetal)" stroke-width="1.5"/>
        <circle cx="45" cy="32" r="2" fill="#FACC15"/><circle cx="75" cy="32" r="2" fill="#FACC15"/>
    </svg>`;
    const thumb = (f, cls = '') => (f?.foto_url
        ? `<div class="fone-thumb ${cls}"><img src="${esc(f.foto_url)}" alt="" loading="lazy"></div>`
        : `<div class="fone-thumb ${cls}" data-f3d="${esc(f?.tipo || 'cabeca')}|${esc(f?.cor || '#1a1a1e')}|${esc(f?.modelo3d_url || '')}">${f?.tipo === 'ouvido' ? ART_OUVIDO : ART_FONE}</div>`);

    // ----- 3D (three.js carregado só quando precisa) -----
    let m3d = null;
    const carregar3D = () => (m3d ||= import('./fone3d.js').catch(() => null));
    let palco3d = null;
    function fecharPalco() { palco3d?.dispose(); palco3d = null; }
    /** Troca as ilustrações 2D da tela pelas fotos 3D do modelo de cada fone. */
    async function aplicarFotos3D() {
        const els = $$('[data-f3d]:not(.stage-art)');
        if (!els.length) return;
        const mod = await carregar3D();
        if (!mod) return;
        const unicos = [...new Set(els.map((el) => el.dataset.f3d))].map((k) => {
            const [tipo, cor, url] = k.split('|');
            return { id: k, tipo, cor, modelo3d_url: url || null };
        });
        let fotos;
        try { fotos = await mod.snapshots(unicos, 280); } catch { return; }
        els.forEach((el) => {
            const src = fotos[el.dataset.f3d];
            if (!src || !el.isConnected) return;
            el.innerHTML = `<img class="render3d" src="${src}" alt="">`;
            el.removeAttribute('data-f3d');
        });
    }
    /** Visualizador 3D em tela cheia: gira em todas as direções e dá zoom. */
    let visor = null;
    async function abrirVisor(f) {
        if (visor) return;
        const el = document.createElement('div');
        el.className = 'viewer';
        el.innerHTML = `<div class="viewer-top">
                <div><div class="fone-brand">${esc(f.marca)}</div><div class="viewer-name">${esc(f.modelo)}</div></div>
                <button class="viewer-close" aria-label="Fechar">✕</button>
            </div>
            <div class="viewer-stage"><span class="spinner"></span></div>
            <div class="viewer-hint">☝ Arraste para girar · 🤏 Pinça para dar zoom</div>`;
        document.body.appendChild(el);
        document.body.style.overflow = 'hidden';
        visor = { el, ctl: null };
        history.pushState({ visor: 1 }, '');
        $('.viewer-close', el).addEventListener('click', () => history.back());
        const mod = await carregar3D();
        if (!visor || visor.el !== el) return;
        const ctl = mod?.mount($('.viewer-stage', el), f, { full: true });
        if (!ctl) { toast('Este celular não consegue mostrar 3D.', 'error'); history.back(); return; }
        visor.ctl = ctl;
    }
    function fecharVisor() {
        if (!visor) return;
        visor.ctl?.dispose();
        visor.el.classList.add('out');
        const el = visor.el;
        setTimeout(() => el.remove(), 250);
        visor = null;
        document.body.style.overflow = '';
    }
    // o botão "voltar" do celular fecha o visualizador em vez de sair da tela
    window.addEventListener('popstate', () => { if (visor) fecharVisor(); });

    /** Palco 3D interativo no lugar da ilustração do fone escolhido. */
    async function abrirPalco(f) {
        const box = $('#stage3d');
        if (!box) return;
        const mod = await carregar3D();
        if (!mod || !box.isConnected) return;
        try {
            palco3d = mod.mount(box, f);
        } catch { palco3d = null; }
    }
    const eqBars = (n = 28) => `<div class="eq" aria-hidden="true">${Array.from({ length: n }, (_, i) => `<i style="--d:${(i * 137) % 900}ms;--h:${30 + ((i * 53) % 70)}%"></i>`).join('')}</div>`;

    function topbar(back) {
        return `<header class="topbar">
            ${back ? `<button class="back" data-go="${esc(back)}"><span>←</span> Voltar</button>` : `<div class="brand">
                <span class="brand-logo"><img src="img/logo.svg" alt="" width="40" height="40"></span>
                <div><b>GYM<span>PULSE</span></b><small>Smart rental fitness</small></div></div>`}
            <button class="install-btn" id="installBtn" ${deferredInstall ? '' : 'hidden'}>↓ Instalar</button>
        </header>`;
    }

    // ==================== Estado ====================
    let catalogo = null;   // { fones, planos, multa_hora_centavos, tolerancia_min, teste }
    let eu = null;         // { cliente, alugueis } — null se ainda não alugou neste celular
    let pollTimer = null;
    let avisoQr = null;    // QR lido com código que não está para alugar: aparece uma vez na tela inicial
    const avisados = new Set();

    async function carregarCatalogo() { catalogo = await api('fones/catalogo'); }
    async function carregarEu() {
        if (!getToken()) { eu = null; return; }
        try {
            eu = await api('fones/eu');
        } catch (err) {
            if (err.status === 401) eu = null; else throw err;
        }
    }
    const meusAbertos = () => (eu?.alugueis || []).filter((a) => a.status === 'ativo' || a.status === 'aguardando' || a.multa_status === 'pendente');
    const multaInfo = () => `${money(catalogo.multa_hora_centavos)} por hora de atraso${catalogo.tolerancia_min ? ` (tolerância de ${catalogo.tolerancia_min} min)` : ''}`;

    // ==================== Cartão ====================
    function bandeira(n) {
        if (/^(4011|4312|4389|4514|4576|5041|5066|5067|509|6277|6362|6363|650|6516|6550)/.test(n)) return 'Elo';
        if (/^(606282|3841)/.test(n)) return 'Hipercard';
        if (/^4/.test(n)) return 'Visa';
        if (/^(5[1-5]|2[2-7])/.test(n)) return 'Mastercard';
        if (/^3[47]/.test(n)) return 'Amex';
        return 'Cartão';
    }
    function luhn(n) {
        let sum = 0;
        for (let i = 0; i < n.length; i++) {
            let d = Number(n[n.length - 1 - i]);
            if (i % 2) { d *= 2; if (d > 9) d -= 9; }
            sum += d;
        }
        return n.length >= 13 && sum % 10 === 0;
    }
    // ----- Mercado Pago (SDK oficial, carregado só quando a pessoa escolhe cartão) -----
    let mpSdk = null;
    function mercadoPago() {
        if (catalogo.gateway !== 'mercadopago') return Promise.resolve(null);
        mpSdk ||= new Promise((resolve, reject) => {
            const s = document.createElement('script');
            s.src = 'https://sdk.mercadopago.com/js/v2';
            s.onload = () => resolve(new window.MercadoPago(catalogo.mp_public_key, { locale: 'pt-BR' }));
            s.onerror = () => { mpSdk = null; reject(new Error('Não consegui carregar o pagamento com cartão. Verifique a internet ou use Pix.')); };
            document.head.appendChild(s);
        });
        return mpSdk;
    }
    const erroMP = (err) => {
        const c = [].concat(err?.cause || err || [])[0];
        const code = String(c?.code || '');
        if (/E301|205/.test(code)) return 'Número do cartão inválido';
        if (/E302|224/.test(code)) return 'Código de segurança (CVV) inválido';
        if (/208|209|325|326/.test(code)) return 'Validade do cartão inválida';
        if (/221|316/.test(code)) return 'Informe o nome impresso no cartão';
        if (/214|324/.test(code)) return 'CPF inválido';
        return c?.message || err?.message || 'Não consegui validar o cartão';
    };

    /**
     * Transforma o cartão digitado em um token.
     * Mercado Pago: o número vai direto do celular para o Mercado Pago (SDK oficial);
     * o nosso servidor só recebe o token de uso único, a bandeira e os 4 últimos dígitos.
     */
    async function tokenizarCartao(form) {
        const numero = digits($('[name=card_numero]', form).value);
        const [mm, aa] = $('[name=card_validade]', form).value.split('/').map((v) => Number(v));
        const cvv = digits($('[name=card_cvv]', form).value);
        const nome = $('[name=card_nome]', form).value.trim();
        if (!luhn(numero)) throw new Error('Número do cartão inválido');
        const fimMes = new Date(2000 + (aa || 0), mm || 0, 1);
        if (!(mm >= 1 && mm <= 12) || fimMes <= new Date()) throw new Error('Validade do cartão inválida');
        if (cvv.length < 3) throw new Error('Código de segurança (CVV) inválido');
        if (nome.length < 3) throw new Error('Informe o nome impresso no cartão');
        const mp = await mercadoPago();
        if (mp) {
            const cpf = digits((form.cpf || $('[name=cpf]'))?.value || eu?.cliente?.cpf);
            let tok;
            try {
                tok = await mp.createCardToken({
                    cardNumber: numero, cardholderName: nome, cardExpirationMonth: pad(mm), cardExpirationYear: String(2000 + aa),
                    securityCode: cvv, identificationType: 'CPF', identificationNumber: cpf,
                });
            } catch (err) { throw new Error(erroMP(err)); }
            const pm = await mp.getPaymentMethods({ bin: numero.slice(0, 8) }).catch(() => null);
            const metodo = pm?.results?.[0];
            if (!metodo) throw new Error('Não reconhecemos a bandeira desse cartão');
            return { token: tok.id, bandeira: metodo.name || bandeira(numero), final: numero.slice(-4), metodo_id: metodo.id, emissor_id: metodo.issuer?.id ?? null };
        }
        const rand = crypto.getRandomValues(new Uint8Array(12)).reduce((s, b) => s + b.toString(16).padStart(2, '0'), '');
        return { token: `tok_teste_${rand}`, bandeira: bandeira(numero), final: numero.slice(-4) };
    }

    /** Campos de forma de pagamento (Pix / cartão salvo / cartão novo). */
    function payFieldsHtml() {
        const salvo = eu?.cliente?.cartao;
        return `<div class="pay-tabs">
                <label class="pay-tab">${ICON_PIX}<input type="radio" name="metodo" value="pix" checked> Pix</label>
                <label class="pay-tab">${ICON_CARD}<input type="radio" name="metodo" value="cartao"> Cartão</label>
            </div>
            <div data-card hidden>
                ${salvo ? `<div class="saved-card" data-saved>
                    <span class="brand-tag">${esc(salvo.bandeira)}</span>
                    <div class="grow">•••• ${esc(salvo.final)}<div class="hint">Cartão salvo</div></div>
                    ${salvo.id ? '<input class="input cvv-mini" name="card_cvv_salvo" inputmode="numeric" autocomplete="cc-csc" placeholder="CVV" maxlength="4" aria-label="Código de segurança">' : ''}
                    <button type="button" class="link-btn" data-new-card>Usar outro</button>
                </div>` : ''}
                <div data-new ${salvo ? 'hidden' : ''}>
                    <div class="field"><label>Número do cartão</label>
                        <input class="input" name="card_numero" inputmode="numeric" autocomplete="cc-number" placeholder="0000 0000 0000 0000" maxlength="23"></div>
                    <div class="field-row">
                        <div class="field"><label>Validade</label>
                            <input class="input" name="card_validade" inputmode="numeric" autocomplete="cc-exp" placeholder="MM/AA" maxlength="5"></div>
                        <div class="field"><label>CVV</label>
                            <input class="input" name="card_cvv" inputmode="numeric" autocomplete="cc-csc" placeholder="123" maxlength="4"></div>
                    </div>
                    <div class="field"><label>Nome impresso no cartão</label>
                        <input class="input" name="card_nome" autocomplete="cc-name" placeholder="Como está no cartão"></div>
                    <label class="check"><input type="checkbox" name="card_salvar" checked>
                        <span>${catalogo.multa_automatica ? "Salvar cartão para os próximos aluguéis e para cobrar atraso automaticamente" : "Salvar cartão para os próximos aluguéis (depois é só digitar o CVV)"}</span></label>
                </div>
            </div>`;
    }
    function bindPayFields(form) {
        const sync = () => {
            const cartao = $('[name=metodo]:checked', form).value === 'cartao';
            $('[data-card]', form).hidden = !cartao;
            form.dispatchEvent(new Event('paychange'));
        };
        $$('[name=metodo]', form).forEach((r) => r.addEventListener('change', sync));
        $('[data-new-card]', form)?.addEventListener('click', () => {
            $('[data-saved]', form).remove();
            $('[data-new]', form).hidden = false;
        });
        const num = $('[name=card_numero]', form);
        num?.addEventListener('input', () => { num.value = digits(num.value).slice(0, 19).replace(/(\d{4})(?=\d)/g, '$1 '); });
        const val = $('[name=card_validade]', form);
        val?.addEventListener('input', () => { const d = digits(val.value).slice(0, 4); val.value = d.length > 2 ? `${d.slice(0, 2)}/${d.slice(2)}` : d; });
        sync();
    }
    /** Lê a forma escolhida. Devolve { metodo, cartao? } pronto para mandar à API. */
    async function readPay(form) {
        const metodo = $('[name=metodo]:checked', form).value;
        if (metodo === 'pix') return { metodo };
        if ($('[data-saved]', form)) {
            const salvo = eu?.cliente?.cartao;
            const mp = salvo?.id ? await mercadoPago() : null;
            if (!mp) return { metodo, cartao: { salvo: true } }; // servidor usa o cartão salvo
            const cvv = digits($('[name=card_cvv_salvo]', form)?.value);
            if (cvv.length < 3) throw new Error('Digite o código de segurança (CVV) do cartão salvo');
            try {
                const tok = await mp.createCardToken({ cardId: salvo.id, securityCode: cvv });
                return { metodo, cartao: { salvo: true, token: tok.id } };
            } catch (err) { throw new Error(erroMP(err)); }
        }
        const cartao = await tokenizarCartao(form);
        cartao.salvar = $('[name=card_salvar]', form).checked;
        return { metodo, cartao };
    }

    function planosHtml(selecionado) {
        return `<div class="plan-grid">${catalogo.planos.map((p, i) => `
            <label class="plan">
                <input type="radio" name="plano" value="${p.id}" ${(selecionado ? p.id === selecionado : i === 0) ? 'checked' : ''}>
                <span class="plan-round"><small>Plano</small><b>${i + 1}</b></span>
                <span class="plan-body">
                    <span class="plan-name">${esc(p.nome)}</span>
                    <span class="plan-dur">${p.nome.toLowerCase() === duracao(p.minutos) ? 'Treino de hoje' : duracao(p.minutos)}</span>
                </span>
                <span class="plan-price">${money(p.preco_centavos)}</span>
                <span class="plan-check" aria-hidden="true">✓</span>
            </label>`).join('')}</div>`;
    }
    const planoSelecionado = (form) => catalogo.planos.find((p) => p.id === Number($('[name=plano]:checked', form)?.value));

    // ==================== TELAS ====================
    function telaHome() {
        const abertos = meusAbertos();
        const minPreco = catalogo.planos.length ? Math.min(...catalogo.planos.map((p) => p.preco_centavos)) : 0;
        const historico = (eu?.alugueis || []).filter((a) => a.status === 'devolvido' && a.multa_status !== 'pendente').slice(0, 5);

        const livres = catalogo.fones.filter((f) => f.disponivel).length;
        const destaque = catalogo.fones.find((f) => f.disponivel) || catalogo.fones[0];

        root.innerHTML = `<div class="shell">
            ${topbar()}
            <section class="hero">
                <p class="kicker">Fones bluetooth para academias</p>
                <h1 class="hero-title"><span>Seu treino</span><span>não pode <span class="fire">parar.</span></span></h1>
                <p class="hero-sub">Esqueceu o fone? Escaneie o QR Code, escolha o seu e pague com Pix ou cartão. <b>Pagou, liberou.</b> Simples assim.</p>
                ${destaque ? `<div class="stage-3d hero-3d" id="stage3d">${thumb(destaque, 'stage-art float')}</div>` : ''}
                <button class="btn btn-primary hero-cta" id="heroCta">Alugar um fone</button>
                ${eqBars()}
                <div class="chips">
                    <span class="chip"><b>${livres}</b> ${livres === 1 ? 'fone livre' : 'fones livres'}</span>
                    <span class="chip">Pix ou cartão</span>
                    <span class="chip">Libera na hora</span>
                </div>
            </section>

            ${abertos.length ? `<div class="section-label">Seu aluguel</div>${abertos.map(miniRent).join('')}` : ''}

            ${avisoQr ? `<div class="notice bad" id="avisoQr" style="margin-top:1.4rem">${esc(avisoQr)}</div>` : ''}
            <div class="section-label" id="escolha">Escolha seu fone</div>
            <div class="fone-grid">
                ${catalogo.fones.length ? catalogo.fones.map((f, i) => {
                    const meu = abertos.find((a) => a.fone?.id === f.id && a.status !== 'devolvido');
                    const pill = f.disponivel ? '<span class="pill ok">Livre</span>'
                        : meu ? '<span class="pill wait">Com você</span>'
                            : `<span class="pill busy">${f.livre_em ? `Livre ${quando(f.livre_em)}` : 'Alugado'}</span>`;
                    return `<button class="fone-card ${f.disponivel || meu ? '' : 'off'}" data-fone="${f.id}" data-meu="${meu ? meu.id : ''}" style="--i:${i}">
                        <span class="num">${pad(i + 1)}</span>
                        <div class="fone-info">
                            ${pill}
                            <div class="fone-brand">${esc(f.marca)}</div>
                            <div class="fone-model">${esc(f.modelo)}</div>
                            ${f.descricao ? `<div class="fone-desc">${esc(f.descricao)}</div>` : ''}
                            ${minPreco ? `<div class="fone-price">a partir de <b>${money(minPreco)}</b></div>` : ''}
                        </div>
                        ${thumb(f, 'float')}
                        <span class="go-arrow">→</span>
                    </button>`;
                }).join('') : '<p class="empty">Nenhum fone cadastrado ainda.</p>'}
            </div>

            ${catalogo.planos.length ? `<div class="section-label">Preços</div>
                <div class="rounds-mini">${catalogo.planos.map((p, i) => `<div class="rm"><small>Plano ${i + 1}</small><b>${esc(p.nome)}</b><span>${money(p.preco_centavos)}</span></div>`).join('')}</div>
                <p class="hint center" style="margin-top:0.8rem">Passou do horário: ${multaInfo()}.</p>` : ''}

            <div class="section-label">Como funciona</div>
            <div class="features">
                <div class="feature" style="--i:0">${ICON_QR}<b>Escaneou, alugou</b><span>Aponte a câmera para o QR Code e escolha o fone em segundos.</span></div>
                <div class="feature" style="--i:1">${ICON_BOLT}<b>Pagou, liberou</b><span>Pix ou cartão salvo. O aluguel libera sozinho na hora.</span></div>
                <div class="feature" style="--i:2">${ICON_PULSE}<b>Treine no seu ritmo</b><span>1 hora, semana ou mês. Devolva na recepção no fim.</span></div>
            </div>

            ${eu?.cliente ? `<div class="section-label">Sua conta</div>
                <div class="history">
                    <div class="history-row"><span>${esc(eu.cliente.nome)}</span><span>${esc(maskPhone(eu.cliente.celular))}</span></div>
                    ${eu.cliente.cartao ? `<div class="history-row"><span>${esc(eu.cliente.cartao.bandeira)} •••• ${esc(eu.cliente.cartao.final)}</span>
                        <span><button class="link-btn" id="rmCard">Remover cartão</button></span></div>` : ''}
                    ${historico.map((a) => `<div class="history-row"><span>${esc(a.fone?.marca)} ${esc(a.fone?.modelo)} · ${esc(a.plano_nome)}</span>
                        <span>${new Date(a.devolvido_em).toLocaleDateString('pt-BR')}</span></div>`).join('')}
                </div>` : ''}

            <p class="footer-note">GymPulse · Smart rental fitness</p>
        </div>`;

        if (destaque) abrirPalco(destaque);
        $('#heroCta').addEventListener('click', () => $('#escolha').scrollIntoView({ behavior: 'smooth', block: 'start' }));
        $$('[data-fone]').forEach((b) => b.addEventListener('click', () => {
            if (b.dataset.meu) return go(`#/aluguel/${b.dataset.meu}`);
            if (b.classList.contains('off')) return toast('Esse fone está alugado agora. Escolha outro.');
            go(`#/fone/${b.dataset.fone}`);
        }));
        $$('[data-rent]').forEach((b) => b.addEventListener('click', () => go(`#/aluguel/${b.dataset.rent}`)));
        $('#rmCard')?.addEventListener('click', async () => {
            if (!confirm('Remover o cartão salvo? Nos próximos aluguéis você digita de novo.')) return;
            try {
                await api('fones/eu/cartao', { method: 'DELETE' });
                await carregarEu();
                toast('Cartão removido', 'ok');
                render();
            } catch (err) { toast(err.message, 'error'); }
        });
    }

    function miniRent(a) {
        const nome = `${esc(a.fone?.marca)} ${esc(a.fone?.modelo)}`;
        if (a.status === 'aguardando') {
            return `<button class="mini-rent" data-rent="${a.id}">${thumb(a.fone)}<div class="grow"><b>${nome}</b>
                <span class="hint">Aguardando pagamento do Pix</span></div><span class="pill wait">Pagar</span></button>`;
        }
        if (a.status === 'devolvido') {
            return `<button class="mini-rent late" data-rent="${a.id}">${thumb(a.fone)}<div class="grow"><b>${nome}</b>
                <span class="hint">Multa de atraso em aberto: ${money(a.multa_centavos)}</span></div><span class="pill busy">Pagar</span></button>`;
        }
        const late = Date.parse(a.fim) < Date.now();
        return `<button class="mini-rent ${late ? 'late' : ''}" data-rent="${a.id}">${thumb(a.fone)}<div class="grow"><b>${nome}</b>
            <span class="hint">${late ? 'Atrasado' : `Até ${quando(a.fim)}`}</span></div>
            <span class="t" data-fim="${esc(a.fim)}">${relogio(Date.parse(a.fim) - Date.now())}</span></button>`;
    }

    function telaFone(id) {
        const f = catalogo.fones.find((x) => x.id === Number(id));
        if (!f) { toast('Fone não encontrado'); return go('#/', true); }
        const minhaReserva = (eu?.alugueis || []).find((a) => a.fone?.id === f.id && a.status === 'aguardando');
        const c = eu?.cliente;

        root.innerHTML = `<div class="shell">
            ${topbar('#/')}
            <section class="stage">
                <span class="stage-code">${esc(f.codigo)}</span>
                <div class="stage-light"></div>
                <div class="stage-3d" id="stage3d">${thumb(f, 'stage-art float')}<span class="drag-hint">↔ Arraste para girar</span><button type="button" class="view3d-btn" id="view3d">⛶ Ver em 3D</button></div>
                <div class="stage-floor"></div>
                <div class="fone-brand">${esc(f.marca)}</div>
                <h1 class="stage-model">${esc(f.modelo)}</h1>
                ${f.descricao ? `<div class="fone-desc">${esc(f.descricao)}</div>` : ''}
                <div style="margin-top:0.6rem">${f.disponivel ? '<span class="pill ok">Livre agora</span>' : minhaReserva ? '<span class="pill wait">Reservado pra você</span>' : '<span class="pill busy">Alugado</span>'}</div>
            </section>

            ${!f.disponivel && !minhaReserva ? `<div class="notice bad">Esse fone está alugado${f.livre_em ? ` até ${quando(f.livre_em)}` : ''}. Escolha outro.</div>
                <button class="btn btn-ghost btn-block" style="margin-top:1rem" data-go="#/">Ver outros fones</button>` : `
            <form id="rentForm" novalidate>
                <div class="section-label"><span class="step">1</span> Escolha o plano</div>
                ${planosHtml()}

                <div class="section-label"><span class="step">2</span> Seus dados</div>
                <div class="field"><label>Nome completo</label>
                    <input class="input" name="nome" autocomplete="name" value="${esc(c?.nome)}" required></div>
                <div class="field-row">
                    <div class="field"><label>Celular</label>
                        <input class="input" name="celular" inputmode="tel" autocomplete="tel-national" placeholder="(00) 00000-0000" value="${esc(maskPhone(c?.celular))}" required></div>
                    <div class="field"><label>CPF</label>
                        <input class="input" name="cpf" inputmode="numeric" placeholder="000.000.000-00" value="${esc(maskCpf(c?.cpf))}" required></div>
                </div>
                <div class="field"><label>E-mail ${catalogo.exige_email ? '' : '<span class="opt">(opcional)</span>'}</label>
                    <input class="input" name="email" type="email" inputmode="email" autocomplete="email" placeholder="voce@email.com" value="${esc(c?.email)}" ${catalogo.exige_email ? 'required' : ''}>
                    <span class="hint">O comprovante do pagamento vai para ele.</span></div>

                <div class="section-label"><span class="step">3</span> Pagamento</div>
                ${payFieldsHtml()}

                <div class="summary">
                    <div class="summary-row"><span>Fone</span><span>${esc(f.marca)} ${esc(f.modelo)}</span></div>
                    <div class="summary-row"><span>Tempo</span><span data-sum-dur></span></div>
                    <div class="summary-row total"><span>Total</span><span data-sum-total></span></div>
                </div>
                <div class="notice">⏱ O tempo começa quando o pagamento é confirmado. Passou do horário: ${multaInfo()}<span data-multa-card></span>.</div>
                ${catalogo.teste ? '<div class="notice test">🧪 Modo de teste: nada é cobrado de verdade. Cartão de teste: 4111 1111 1111 1111, validade futura, qualquer CVV.</div>' : ''}
                <button class="btn btn-primary btn-block btn-xl" type="submit" style="margin-top:1.2rem" data-pay></button>
            </form>`}
        </div>`;

        abrirPalco(f);
        $('#view3d')?.addEventListener('click', () => abrirVisor(f));
        const form = $('#rentForm');
        if (!form) return;
        const atualizar = () => {
            const p = planoSelecionado(form);
            $('[data-sum-dur]', form).textContent = p ? (p.nome.toLowerCase() === duracao(p.minutos) ? p.nome : `${p.nome} · ${duracao(p.minutos)}`) : '—';
            $('[data-sum-total]', form).textContent = p ? money(p.preco_centavos) : '—';
            const cartao = $('[name=metodo]:checked', form).value === 'cartao';
            $('[data-pay]', form).textContent = p ? `${cartao ? 'Pagar' : 'Gerar Pix de'} ${money(p.preco_centavos)}` : 'Escolha um plano';
            $('[data-multa-card]', form).textContent = catalogo.multa_automatica && (cartao || eu?.cliente?.cartao) ? ', cobrado no cartão salvo' : '';
        };
        $$('[name=plano]', form).forEach((r) => r.addEventListener('change', atualizar));
        form.addEventListener('paychange', atualizar);
        bindPayFields(form);
        bindMasks(form);
        atualizar();

        form.addEventListener('submit', (e) => {
            e.preventDefault();
            const btn = $('[data-pay]', form);
            busy(btn, 'Processando...', async () => {
                const p = planoSelecionado(form);
                if (!p) throw new Error('Escolha um plano');
                if (catalogo.exige_email && !/^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i.test(form.email.value.trim())) throw new Error('Informe um e-mail válido');
                const pay = await readPay(form);
                let r;
                try {
                    r = await api('fones/alugar', {
                        method: 'POST',
                        body: {
                            fone_id: f.id, plano_id: p.id, nome: form.nome.value, celular: form.celular.value, cpf: form.cpf.value, email: form.email.value, ...pay,
                        },
                    });
                } catch (err) {
                    if (err.data?.token) setToken(err.data.token);
                    if (err.status === 409) await carregarCatalogo().catch(() => {});
                    throw err;
                }
                if (r.token) setToken(r.token);
                await carregarEu();
                if (r.pagamento.status === 'pago') {
                    vibrar();
                    toast('Pagamento aprovado! Pode pegar o fone. 🎧', 'ok');
                    go(`#/aluguel/${r.aluguel.id}`);
                } else {
                    go(`#/pagar/${r.pagamento.id}`);
                }
            });
        });
    }

    async function telaPagar(id) {
        let data;
        try {
            data = await api(`fones/pagamentos/${id}`);
        } catch (err) {
            toast(err.message, 'error');
            return go('#/', true);
        }
        const { pagamento: p, aluguel: a } = data;
        if (p.status === 'pago') return pagamentoConfirmado(p, a);

        if (p.metodo === 'cartao') return telaAnalise(p, a);
        const expirado = p.status !== 'pendente';
        const titulo = { aluguel: 'Aluguel', renovacao: 'Mais tempo', multa: 'Multa de atraso' }[p.tipo];
        root.innerHTML = `<div class="shell">
            ${topbar('#/')}
            <h1 class="page-title">Pague com<span class="accent">Pix</span></h1>
            <p class="page-sub">${titulo} · ${esc(a.fone?.marca)} ${esc(a.fone?.modelo)}${p.plano_nome ? ` · ${esc(p.plano_nome)}` : ''}</p>
            ${expirado ? `<div class="notice bad">Esse Pix expirou e o fone foi liberado para outra pessoa. Se ainda quiser, comece de novo.</div>
                <button class="btn btn-primary btn-block" style="margin-top:1rem" data-go="#/">Voltar aos fones</button>` : `
            <div class="pix-box">
                <small class="pix-label">Valor</small>
                <div class="pix-amount">${money(p.valor_centavos)}</div>
                <div class="pix-frame"><span class="c tl"></span><span class="c tr"></span><span class="c bl"></span><span class="c br"></span>
                    <div class="pix-qr" id="pixQr"></div><span class="laser"></span></div>
                <div class="pix-code" id="pixCode">${esc(p.pix_copia_cola)}</div>
                <button class="btn btn-primary btn-block" id="copyPix">Copiar código Pix</button>
                <div class="waiting"><span class="spinner"></span> Aguardando pagamento… libera sozinho</div>
                <p class="hint" style="margin-top:0.4rem">Expira em <b data-expira="${esc(p.expira_em)}"></b></p>
            </div>
            <p class="hint" style="margin-top:0.9rem;text-align:center">No app do banco: <b>Pix → Pagar com QR code</b> ou <b>Pix copia e cola</b>.</p>
            ${catalogo.teste ? '<button class="btn btn-ok btn-block" style="margin-top:1rem" id="simular">🧪 Simular pagamento (teste)</button>' : ''}
            ${p.tipo === 'aluguel' ? '<button class="btn btn-ghost btn-block" style="margin-top:0.6rem" id="cancelar">Cancelar e liberar o fone</button>' : ''}`}
        </div>`;
        if (expirado) return;

        try {
            const qr = window.qrcode(0, 'M');
            qr.addData(p.pix_copia_cola);
            qr.make();
            $('#pixQr').innerHTML = qr.createSvgTag({ cellSize: 6, margin: 0, scalable: true });
        } catch { $('#pixQr').hidden = true; }

        $('#copyPix').addEventListener('click', async () => {
            try {
                await navigator.clipboard.writeText(p.pix_copia_cola);
            } catch {
                const r = document.createRange();
                r.selectNodeContents($('#pixCode'));
                getSelection().removeAllRanges();
                getSelection().addRange(r);
                document.execCommand('copy');
            }
            toast('Código copiado. Cole no app do banco.', 'ok');
        });
        $('#simular')?.addEventListener('click', (e) => busy(e.currentTarget, 'Confirmando...', async () => {
            const r = await api(`fones/pagamentos/${p.id}/simular`, { method: 'POST' });
            pagamentoConfirmado(r.pagamento, r.aluguel);
        }));
        $('#cancelar')?.addEventListener('click', (e) => {
            if (!confirm('Cancelar o aluguel? O fone fica livre para outra pessoa.')) return;
            busy(e.currentTarget, 'Cancelando...', async () => {
                await api(`fones/alugueis/${a.id}/cancelar`, { method: 'POST' });
                await Promise.all([carregarCatalogo(), carregarEu()]);
                go('#/', true);
            });
        });

        // confere o pagamento a cada 3 s enquanto a tela estiver aberta
        const rota = location.hash;
        pollTimer = setInterval(async () => {
            if (location.hash !== rota || document.hidden) return;
            try {
                const r = await api(`fones/pagamentos/${p.id}`);
                if (r.pagamento.status === 'pago') pagamentoConfirmado(r.pagamento, r.aluguel);
                else if (r.pagamento.status !== 'pendente') render();
            } catch { /* tenta de novo */ }
        }, 3000);
    }

    /** Cartão que o banco ainda está analisando: espera a resposta sozinho. */
    function telaAnalise(p, a) {
        const recusado = p.status !== 'pendente';
        root.innerHTML = `<div class="shell">
            ${topbar('#/')}
            <h1 class="page-title">${recusado ? 'Pagamento' : 'Analisando'}<span class="accent">${recusado ? 'recusado' : 'seu cartão'}</span></h1>
            <p class="page-sub">${esc(a.fone?.marca)} ${esc(a.fone?.modelo)} · ${money(p.valor_centavos)}</p>
            ${recusado ? `<div class="notice bad">O banco não aprovou esse pagamento. Tente de novo com Pix ou outro cartão.</div>
                <button class="btn btn-primary btn-block" style="margin-top:1rem" data-go="#/">Voltar aos fones</button>`
                : `<div class="pix-box"><div class="waiting" style="margin-top:0"><span class="spinner"></span> O banco está conferindo o pagamento…</div>
                <p class="hint" style="margin-top:0.6rem">Costuma levar menos de 1 minuto. Pode deixar esta tela aberta: libera sozinho.</p></div>`}
        </div>`;
        if (recusado) return;
        const rota = location.hash;
        pollTimer = setInterval(async () => {
            if (location.hash !== rota || document.hidden) return;
            try {
                const r = await api(`fones/pagamentos/${p.id}`);
                if (r.pagamento.status === 'pago') pagamentoConfirmado(r.pagamento, r.aluguel);
                else if (r.pagamento.status !== 'pendente') render();
            } catch { /* tenta de novo */ }
        }, 4000);
    }

    async function pagamentoConfirmado(p, a) {
        stopPoll();
        vibrar();
        const [titulo, sub] = {
            aluguel: ['Liberado!', 'Pode retirar o fone na recepção. Bom treino!'],
            renovacao: ['Mais tempo!', 'Seu tempo foi estendido.'],
            multa: ['Quitado!', 'Multa paga. Valeu!'],
        }[p.tipo];
        await Promise.all([carregarCatalogo(), carregarEu(), celebrar(titulo, sub)]).catch(() => {});
        go(p.tipo === 'multa' ? '#/' : `#/aluguel/${a.id}`, true);
    }

    function telaAluguel(id) {
        const a = (eu?.alugueis || []).find((x) => x.id === Number(id));
        if (!a) { toast('Aluguel não encontrado neste celular'); return go('#/', true); }
        if (a.status === 'aguardando' && a.pagamento_pendente) return go(`#/pagar/${a.pagamento_pendente.id}`, true);
        const nome = `${esc(a.fone?.marca)} ${esc(a.fone?.modelo)}`;

        if (a.status !== 'ativo') {
            const multaAberta = a.multa_status === 'pendente';
            root.innerHTML = `<div class="shell">${topbar('#/')}
                <div class="rent-card ${multaAberta ? 'late' : ''}" style="margin-top:1rem">
                    <div class="kicker">${a.status === 'devolvido' ? 'Devolvido' : 'Encerrado'}</div>
                    <h2>${nome}</h2>
                    <p class="hint">${esc(a.plano_nome)}${a.devolvido_em ? ` · devolvido ${quando(a.devolvido_em)}` : ''}</p>
                </div>
                ${multaAberta ? `<div class="notice bad">Você devolveu depois do horário. Multa de atraso: <b>&nbsp;${money(a.multa_centavos)}</b></div>
                    ${a.pagamento_pendente ? `<button class="btn btn-primary btn-block" style="margin-top:1rem" data-go="#/pagar/${a.pagamento_pendente.id}">Ver Pix da multa</button>` : ''}
                    <button class="btn ${a.pagamento_pendente ? 'btn-ghost' : 'btn-primary'} btn-block" style="margin-top:0.6rem" id="payFine">Pagar multa</button>`
                    : a.multa_status === 'paga' ? `<div class="notice">Multa de ${money(a.multa_centavos)} paga. ✓</div>`
                        : '<div class="notice">Devolvido no horário. Valeu! 👊</div>'}
                <button class="btn btn-ghost btn-block" style="margin-top:0.6rem" data-go="#/">Voltar aos fones</button>
            </div>`;
            $('#payFine')?.addEventListener('click', () => sheetPagarMulta(a));
            return;
        }

        const total = Date.parse(a.fim) - Date.parse(a.inicio);
        root.innerHTML = `<div class="shell">${topbar('#/')}
            <section class="fight" id="rentCard">
                <div class="kicker"><span class="live"></span> Aluguel em andamento</div>
                <h2>${nome}</h2>
                <p class="hint">${esc(a.plano_nome)} · desde ${quando(a.inicio)}</p>
                <div class="dial">
                    <svg viewBox="0 0 220 220" aria-hidden="true">
                        <circle class="dial-ticks" cx="110" cy="110" r="102"/>
                        <circle class="dial-track" cx="110" cy="110" r="90"/>
                        <circle class="dial-prog" cx="110" cy="110" r="90" pathLength="1000" data-ring/>
                    </svg>
                    <div class="dial-center">
                        <div class="clock" data-fim="${esc(a.fim)}"></div>
                        <small data-fim-label></small>
                    </div>
                </div>
                ${eqBars(22)}
            </section>
            <div class="notice bad" data-late hidden></div>
            <div class="btn-row">
                <button class="btn btn-primary" id="renew">+ Tempo</button>
                <button class="btn btn-ghost" id="giveBack">Devolvi</button>
            </div>
            ${avisoPushHtml()}
            <p class="hint" style="margin-top:1rem;text-align:center">Passou do horário: ${multaInfo()}.<br>Deixe esta tela salva: é aqui que você vê quanto tempo falta.</p>
        </div>`;
        $('#pushOn')?.addEventListener('click', (e) => {
            const el = e.currentTarget;
            el.disabled = true;
            ativarAvisos().then(() => el.remove()).catch((err) => { el.disabled = false; toast(err.message, 'error'); });
        });

        const tickCard = () => {
            const rest = Date.parse(a.fim) - Date.now();
            const late = rest < 0;
            $('#rentCard')?.classList.toggle('late', late);
            const label = $('[data-fim-label]');
            if (!label) return;
            label.textContent = late ? `Atrasado · era até ${quando(a.fim)}` : `Devolver ${quando(a.fim)}`;
            const frac = late ? 1 : Math.max(0, Math.min(1, rest / total));
            $('[data-ring]').style.strokeDashoffset = String(1000 - frac * 1000);
            const box = $('[data-late]');
            if (late) {
                const atrasoMin = Math.floor(-rest / 60000);
                const multa = atrasoMin > catalogo.tolerancia_min ? Math.ceil(atrasoMin / 60) * catalogo.multa_hora_centavos : 0;
                box.hidden = false;
                box.textContent = multa
                    ? `Atrasado há ${atrasoMin} min. Multa até agora: ${money(multa)}. Devolva o fone ou adicione tempo.`
                    : `Atrasado há ${atrasoMin} min. Ainda está na tolerância de ${catalogo.tolerancia_min} min.`;
            } else box.hidden = true;
        };
        cardTick = tickCard;
        tick();

        $('#renew').addEventListener('click', () => sheetRenovar(a));
        $('#giveBack').addEventListener('click', () => sheetDevolver(a));
    }

    // ==================== Notificações ====================
    const pushSuportado = () => !window.DemoAPI?.ativo && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
    const ehIOS = () => /iphone|ipad|ipod/i.test(navigator.userAgent);
    function avisoPushHtml() {
        if (window.DemoAPI?.ativo || eu?.push) return '';
        if (!pushSuportado()) {
            return ehIOS() ? '<div class="push-card"><b>🔔 Quer ser avisado antes de acabar?</b><span>No iPhone: toque em Compartilhar → <b>Adicionar à Tela de Início</b> e abra o GymPulse por lá.</span></div>' : '';
        }
        if (Notification.permission === 'denied') return '';
        return `<button class="push-card" id="pushOn"><b>🔔 Me avise antes de acabar</b><span>Mandamos uma notificação 10 min antes e se passar do horário. Funciona com o app fechado.</span></button>`;
    }
    function chaveBytes(b64) {
        const pad64 = '='.repeat((4 - (b64.length % 4)) % 4);
        const raw = atob((b64 + pad64).replace(/-/g, '+').replace(/_/g, '/'));
        return Uint8Array.from(raw, (c) => c.charCodeAt(0));
    }
    async function ativarAvisos() {
        const perm = await Notification.requestPermission();
        if (perm !== 'granted') throw new Error('Notificações bloqueadas. Libere nas configurações do navegador.');
        const reg = await navigator.serviceWorker.ready;
        const { chave } = await api('fones/push/chave');
        const sub = (await reg.pushManager.getSubscription()) || await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: chaveBytes(chave) });
        const r = await api('fones/push', { method: 'POST', body: sub.toJSON() });
        if (eu) eu.push = true;
        toast(r.message, 'ok');
    }

    // ==================== Sheets ====================
    function sheetRenovar(a) {
        const sheet = openSheet(`<h3>Mais tempo</h3>
            <p class="hint" style="margin-bottom:1rem">O tempo novo soma ao final do aluguel atual (${quando(a.fim)}).</p>
            <form id="renewForm">${planosHtml()}<div style="height:1rem"></div>${payFieldsHtml()}
                <button class="btn btn-primary btn-block" type="submit" style="margin-top:1rem" data-pay>Adicionar tempo</button>
                <button class="btn btn-ghost btn-block" type="button" style="margin-top:0.5rem" data-close>Voltar</button>
            </form>`);
        const form = $('#renewForm', sheet);
        bindPayFields(form);
        $('[data-close]', form).addEventListener('click', closeSheet);
        form.addEventListener('submit', (e) => {
            e.preventDefault();
            busy($('[data-pay]', form), 'Processando...', async () => {
                const p = planoSelecionado(form);
                if (!p) throw new Error('Escolha um plano');
                const pay = await readPay(form);
                const r = await api(`fones/alugueis/${a.id}/renovar`, { method: 'POST', body: { plano_id: p.id, ...pay } });
                closeSheet();
                if (r.pagamento.status === 'pago') return pagamentoConfirmado(r.pagamento, r.aluguel);
                go(`#/pagar/${r.pagamento.id}`);
            });
        });
    }

    function sheetDevolver(a) {
        const rest = Date.parse(a.fim) - Date.now();
        const atrasoMin = Math.floor(-rest / 60000);
        const multa = rest < 0 && atrasoMin > catalogo.tolerancia_min ? Math.ceil(atrasoMin / 60) * catalogo.multa_hora_centavos : 0;
        const sheet = openSheet(`<h3>Devolver o fone</h3>
            <p class="hint" style="margin-bottom:1rem">Entregue o <b>${esc(a.fone?.marca)} ${esc(a.fone?.modelo)}</b> na recepção e confirme.
            ${rest > 0 ? 'O tempo que sobrou não é devolvido.' : ''}</p>
            ${multa ? `<div class="notice bad">Atraso de ${atrasoMin} min: multa de ${money(multa)}${catalogo.multa_automatica && eu?.cliente?.cartao ? ', cobrada no cartão salvo' : ', paga em seguida no Pix ou cartão'}.</div>` : ''}
            <button class="btn btn-primary btn-block" style="margin-top:1rem" id="confirmBack">Já devolvi o fone</button>
            <button class="btn btn-ghost btn-block" style="margin-top:0.5rem" data-close>Ainda não</button>`);
        $('[data-close]', sheet).addEventListener('click', closeSheet);
        $('#confirmBack', sheet).addEventListener('click', (e) => busy(e.currentTarget, 'Confirmando...', async () => {
            const r = await api(`fones/alugueis/${a.id}/devolver`, { method: 'POST' });
            closeSheet();
            await Promise.all([carregarCatalogo(), carregarEu()]);
            toast(r.aluguel.multa_status === 'pendente' ? 'Devolvido. Falta pagar a multa de atraso.' : 'Devolvido. Valeu! 👊', r.aluguel.multa_status === 'pendente' ? '' : 'ok');
            go(`#/aluguel/${a.id}`, true);
        }));
    }

    function sheetPagarMulta(a) {
        const sheet = openSheet(`<h3>Pagar multa</h3>
            <p class="hint" style="margin-bottom:1rem">Atraso na devolução do ${esc(a.fone?.marca)} ${esc(a.fone?.modelo)}: <b>${money(a.multa_centavos)}</b></p>
            <form id="fineForm">${payFieldsHtml()}
                <button class="btn btn-primary btn-block" type="submit" style="margin-top:1rem" data-pay>Pagar ${money(a.multa_centavos)}</button>
                <button class="btn btn-ghost btn-block" type="button" style="margin-top:0.5rem" data-close>Voltar</button>
            </form>`);
        const form = $('#fineForm', sheet);
        bindPayFields(form);
        $('[data-close]', form).addEventListener('click', closeSheet);
        form.addEventListener('submit', (e) => {
            e.preventDefault();
            busy($('[data-pay]', form), 'Processando...', async () => {
                const pay = await readPay(form);
                const r = await api(`fones/alugueis/${a.id}/pagar-multa`, { method: 'POST', body: pay });
                closeSheet();
                if (r.pagamento.status === 'pago') return pagamentoConfirmado(r.pagamento, r.aluguel);
                go(`#/pagar/${r.pagamento.id}`);
            });
        });
    }

    // ==================== Máscaras ====================
    function maskPhone(v) {
        const d = digits(v).slice(0, 11);
        if (!d) return '';
        if (d.length <= 2) return `(${d}`;
        if (d.length <= 6) return `(${d.slice(0, 2)}) ${d.slice(2)}`;
        if (d.length <= 10) return `(${d.slice(0, 2)}) ${d.slice(2, 6)}-${d.slice(6)}`;
        return `(${d.slice(0, 2)}) ${d.slice(2, 7)}-${d.slice(7)}`;
    }
    function maskCpf(v) {
        const d = digits(v).slice(0, 11);
        return d.replace(/(\d{3})(\d)/, '$1.$2').replace(/(\d{3})(\d)/, '$1.$2').replace(/(\d{3})(\d{1,2})$/, '$1-$2');
    }
    function bindMasks(form) {
        form.celular.addEventListener('input', () => { form.celular.value = maskPhone(form.celular.value); });
        form.cpf.addEventListener('input', () => { form.cpf.value = maskCpf(form.cpf.value); });
    }

    // ==================== Efeitos ====================
    const calmo = matchMedia('(prefers-reduced-motion: reduce)').matches;

    /** Tela cheia de comemoração ("LIBERADO!"). Resolve quando some. */
    function celebrar(titulo, sub) {
        return new Promise((resolve) => {
            const el = document.createElement('div');
            el.className = 'celebrate';
            const faiscas = calmo ? '' : Array.from({ length: 26 }, (_, i) => {
                const ang = (i / 26) * 360 + (i % 3) * 7;
                const dist = 120 + ((i * 47) % 110);
                return `<i style="--a:${ang}deg;--r:${dist}px;--t:${(i % 5) * 40}ms"></i>`;
            }).join('');
            el.innerHTML = `<div class="rays"></div><div class="sparks">${faiscas}</div>
                <div class="stamp">${ART_FONE}<h2>${esc(titulo)}</h2><p>${esc(sub)}</p></div>`;
            document.body.appendChild(el);
            const fim = () => { el.classList.add('out'); setTimeout(() => { el.remove(); resolve(); }, 380); };
            const t = setTimeout(fim, calmo ? 1200 : 2300);
            el.addEventListener('click', () => { clearTimeout(t); fim(); }, { once: true });
        });
    }

    // ==================== Relógio ====================
    let cardTick = null;
    function tick() {
        const agora = Date.now();
        $$('[data-fim]').forEach((el) => {
            const rest = Date.parse(el.dataset.fim) - agora;
            el.textContent = rest < 0 ? `+${relogio(rest)}` : relogio(rest);
        });
        $$('[data-expira]').forEach((el) => {
            const rest = Date.parse(el.dataset.expira) - agora;
            el.textContent = rest > 0 ? relogio(rest).replace(/^00:/, '') : 'agora';
        });
        cardTick?.();
        // aviso quando faltar 5 min
        for (const a of eu?.alugueis || []) {
            if (a.status !== 'ativo') continue;
            const rest = Date.parse(a.fim) - agora;
            if (rest > 0 && rest < 5 * 60000 && !avisados.has(a.id)) {
                avisados.add(a.id);
                vibrar();
                toast(`Faltam ${Math.ceil(rest / 60000)} min do seu aluguel. Devolva ou adicione tempo.`);
            }
        }
    }
    setInterval(tick, 1000);
    const vibrar = () => { try { navigator.vibrate?.([80, 60, 80]); } catch { /* ignore */ } };

    // ==================== Navegação ====================
    function go(hash, replace = false) {
        if (location.hash === hash) return render();
        if (replace) { history.replaceState(null, '', hash); render(); } else location.hash = hash;
    }
    const stopPoll = () => { clearInterval(pollTimer); pollTimer = null; };

    function render(rolarProTopo = true) {
        stopPoll();
        closeSheet();
        fecharPalco();
        fecharVisor();
        cardTick = null;
        const [, tela, id] = (location.hash.replace(/^#\/?/, '').match(/^([a-z]*)\/?(\d*)/) || []);
        if (tela === 'fone') telaFone(id);
        else if (tela === 'pagar') telaPagar(id);
        else if (tela === 'aluguel') telaAluguel(id);
        else telaHome();
        if (rolarProTopo) window.scrollTo(0, 0);
        tick();
        aplicarFotos3D();
    }
    window.addEventListener('hashchange', () => render());
    document.addEventListener('click', (e) => {
        const el = e.target.closest('[data-go]');
        if (el) { e.preventDefault(); go(el.dataset.go); }
    });

    // Volta para a tela: atualiza disponibilidade e aluguéis
    document.addEventListener('visibilitychange', async () => {
        if (document.hidden || !catalogo) return;
        if (/^#\/(pagar|fone)/.test(location.hash) || !$('#sheet').hidden) return; // não atrapalha quem está pagando
        try { await Promise.all([carregarCatalogo(), carregarEu()]); render(false); } catch { /* offline */ }
    });

    // ==================== PWA ====================
    let deferredInstall = null;
    window.addEventListener('beforeinstallprompt', (e) => {
        e.preventDefault();
        deferredInstall = e;
        const b = $('#installBtn');
        if (b) b.hidden = false;
    });
    document.addEventListener('click', async (e) => {
        if (!e.target.closest('#installBtn') || !deferredInstall) return;
        deferredInstall.prompt();
        await deferredInstall.userChoice.catch(() => {});
        deferredInstall = null;
        e.target.closest('#installBtn').hidden = true;
    });
    if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
    const syncOnline = () => { $('#offlineBar').hidden = navigator.onLine; };
    window.addEventListener('online', syncOnline);
    window.addEventListener('offline', syncOnline);
    syncOnline();

    // ==================== Início ====================
    (async () => {
        try {
            await Promise.all([carregarCatalogo(), carregarEu()]);
        } catch (err) {
            root.innerHTML = `<div class="shell">${topbar()}<p class="empty" style="margin-top:2rem">${esc(err.message)}</p>
                <button class="btn btn-primary btn-block" style="margin-top:1rem" onclick="location.reload()">Tentar de novo</button></div>`;
            $('#splash').classList.add('out');
            return;
        }
        // QR colado no fone: /?f=JBL01
        const codigo = new URLSearchParams(location.search).get('f');
        if (codigo) {
            const f = catalogo.fones.find((x) => x.codigo.toUpperCase() === codigo.toUpperCase());
            const meu = f && meusAbertos().find((a) => a.fone?.id === f.id && a.status !== 'devolvido');
            history.replaceState(null, '', location.pathname + (meu ? `#/aluguel/${meu.id}` : f ? `#/fone/${f.id}` : '#/'));
            if (!f) {
                const cod = codigo.trim().toUpperCase().slice(0, 20);
                avisoQr = catalogo.fones.length
                    ? `O fone ${cod} não está disponível para aluguel (código não encontrado ou fora de uso). Escolha um dos fones abaixo.`
                    : `O fone ${cod} não está disponível para aluguel. Nenhum fone cadastrado ainda: fale com a recepção.`;
            }
        } else if (!location.hash) {
            // tem aluguel rolando? abre direto nele
            const ativo = meusAbertos().find((a) => a.status === 'ativo');
            if (ativo) history.replaceState(null, '', `#/aluguel/${ativo.id}`);
        }
        render();
        if (avisoQr) {
            avisoQr = null; // só na primeira tela
            setTimeout(() => $('#avisoQr')?.scrollIntoView({ behavior: 'smooth', block: 'center' }), 400);
        }
        setTimeout(() => $('#splash').classList.add('out'), 250);

        // atualiza a cada 30 s (disponibilidade, renovação feita em outro aparelho etc.)
        setInterval(async () => {
            if (document.hidden || /^#\/(pagar|fone)/.test(location.hash) || !$('#sheet').hidden) return;
            try {
                await Promise.all([carregarCatalogo(), carregarEu()]);
                render(false);
            } catch { /* offline */ }
        }, 30000);
    })();
})();
