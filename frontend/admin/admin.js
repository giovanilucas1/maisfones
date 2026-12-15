/* Painel do aluguel de fones: login, aluguéis, cadastro de fones/QR, planos e conta. */
(() => {
    'use strict';

    const $ = (sel) => document.querySelector(sel);
    const $$ = (sel) => [...document.querySelectorAll(sel)];
    const KEY = 'maisFonesAdmin';

    const escapeHtml = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    })[c]);

    // ==================== Sessão e API ====================
    const getSession = () => { try { return JSON.parse(localStorage.getItem(KEY)); } catch { return null; } };
    const setSession = (s) => localStorage.setItem(KEY, JSON.stringify(s));
    const clearSession = () => localStorage.removeItem(KEY);

    /** fetch autenticado. `body` pode ser objeto (vira JSON) ou FormData. Em 401 volta para o login. */
    async function api(path, { method = 'GET', body } = {}) {
        const session = getSession();
        const headers = {};
        if (session?.token) headers.Authorization = `Bearer ${session.token}`;
        if (window.DemoAPI?.ativo) {
            try {
                return await window.DemoAPI.call(method, path, body, headers);
            } catch (err) {
                if (err.status === 401 && session && path !== '/api/auth/login') { clearSession(); showLogin(); }
                throw err;
            }
        }
        if (body && !(body instanceof FormData)) {
            headers['Content-Type'] = 'application/json';
            body = JSON.stringify(body);
        }
        let res;
        try {
            res = await fetch(path, { method, headers, body });
        } catch {
            throw new Error('Sem conexão com o servidor');
        }
        const data = await res.json().catch(() => ({}));
        if (res.status === 401 && session && path !== '/api/auth/login') {
            clearSession();
            showLogin();
            throw new Error(data.message || 'Sessão expirada');
        }
        if (!res.ok) throw new Error(data.message || `Erro ${res.status}`);
        return data;
    }

    // ==================== Toast e helpers ====================
    function toast(message, type = 'success') {
        const el = document.createElement('div');
        el.className = `toast ${type}`;
        el.textContent = message;
        $('#toasts').appendChild(el);
        setTimeout(() => el.remove(), type === 'error' ? 6000 : 3500);
    }

    async function withButton(btn, label, fn) {
        const original = btn.textContent;
        btn.disabled = true;
        btn.textContent = label;
        try {
            await fn();
        } catch (err) {
            toast(err.message, 'error');
        } finally {
            btn.disabled = false;
            btn.textContent = original;
        }
    }

    function previewFile(input, previewBox) {
        const file = input.files[0];
        const img = previewBox.querySelector('img');
        if (img.dataset.objectUrl) URL.revokeObjectURL(img.dataset.objectUrl);
        if (!file) { previewBox.hidden = true; return; }
        img.dataset.objectUrl = img.src = URL.createObjectURL(file);
        previewBox.hidden = false;
    }
    function showPreview(previewBox, src) {
        previewBox.querySelector('img').src = src || '';
        previewBox.hidden = !src;
    }
    function formatPhone(digits) {
        const d = String(digits || '');
        if (d.length === 11) return `(${d.slice(0, 2)}) ${d.slice(2, 7)}-${d.slice(7)}`;
        if (d.length === 10) return `(${d.slice(0, 2)}) ${d.slice(2, 6)}-${d.slice(6)}`;
        return d;
    }
    function qrSvg(text) {
        const qr = window.qrcode(0, 'M');
        qr.addData(text);
        qr.make();
        return qr.createSvgTag({ cellSize: 10, margin: 2, scalable: true });
    }

    // ==================== Abas ====================
    const loaders = {};
    function switchTab(name) {
        $$('.tab-btn').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.tab === name)));
        $$('[role="tabpanel"]').forEach((p) => { p.hidden = p.id !== `tab-${name}`; });
        loaders[name]?.();
        try { sessionStorage.setItem('fonesTab', name); } catch { /* ignore */ }
    }
    $$('.tab-btn').forEach((b) => b.addEventListener('click', () => switchTab(b.dataset.tab)));

    // ==================== ALUGUEL DE FONES ====================
    const moneyBR = (c) => (Number(c || 0) / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
    const parseMoney = (v) => {
        const s = String(v ?? '').trim().replace(/[R$\s]/g, '');
        const n = s.includes(',') ? Number(s.replace(/\./g, '').replace(',', '.')) : Number(s);
        return Number.isFinite(n) ? Math.round(n * 100) : NaN;
    };
    const centsInput = (c) => (Number(c || 0) / 100).toFixed(2).replace('.', ',');
    const pad2 = (n) => String(n).padStart(2, '0');
    const fmtWhen = (iso) => {
        if (!iso) return '';
        const d = new Date(iso);
        return `${pad2(d.getDate())}/${pad2(d.getMonth() + 1)} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
    };
    const fmtLeft = (ms) => {
        const s = Math.floor(Math.abs(ms) / 1000);
        const d = Math.floor(s / 86400);
        const h = Math.floor((s % 86400) / 3600);
        const m = Math.floor((s % 3600) / 60);
        const txt = d ? `${d}d ${pad2(h)}h${pad2(m)}` : `${pad2(h)}:${pad2(m)}:${pad2(s % 60)}`;
        return ms < 0 ? `atrasado ${txt}` : `faltam ${txt}`;
    };
    // Endereço público do app (APP_URL do servidor). Os QRs apontam sempre para ele, mesmo que o
    // painel tenha sido aberto por outro endereço. Sem APP_URL (demo, teste local), usa o endereço desta página.
    let appBasePromise = null;
    function appBase() {
        const local = () => new URL('../', location.href.split(/[?#]/)[0]).href;
        appBasePromise ||= api('/api/app')
            .then((r) => (r.app_url ? `${r.app_url.replace(/\/+$/, '')}/` : local()))
            .catch(() => { appBasePromise = null; return local(); });
        return appBasePromise;
    }
    const foneUrl = (base, codigo) => `${base}?f=${encodeURIComponent(codigo)}`;
    const hostDe = (base) => new URL(base).host + new URL(base).pathname.replace(/\/$/, '');
    const foneThumb = (f) => `<div class="item-thumb">${f?.foto_url ? `<img src="${escapeHtml(f.foto_url)}" alt="" loading="lazy">` : '🎧'}</div>`;

    // ----- Aluguéis -----
    let rentals = [];
    const RENT_STATUS = { ativo: ['Em uso', 'on'], aguardando: ['Aguardando Pix', 'wait'], devolvido: ['Devolvido', 'off'], cancelado: ['Cancelado', 'off'] };

    function renderRentals() {
        const list = $('#rentList');
        const abertos = rentals.filter((a) => a.status !== 'devolvido' || a.multa_status === 'pendente').length;
        $('#rentCount').textContent = abertos ? `${abertos} em aberto` : '';
        if (!rentals.length) {
            list.innerHTML = fones.length ? '<p class="empty">Nenhum aluguel ainda.</p>'
                : `<div class="empty"><b>Nenhum fone cadastrado ainda.</b><br>Cadastre os fones da academia para começar a alugar.<br>
                    <button class="btn btn-primary btn-sm" data-action="cadastrar" style="margin-top:0.9rem">+ Cadastrar fones</button></div>`;
            return;
        }
        list.innerHTML = rentals.map((a) => {
            const late = a.status === 'ativo' && Date.parse(a.fim) < Date.now();
            const [label, cls] = RENT_STATUS[a.status] || [a.status, 'off'];
            const fone = a.fone ? `${a.fone.marca} ${a.fone.modelo}` : 'Fone removido';
            const wa = a.cliente?.celular ? `https://wa.me/55${a.cliente.celular}` : null;
            let multa = '';
            if (a.status === 'ativo' && a.multa_centavos) multa = `<span class="badge off">Multa até agora ${moneyBR(a.multa_centavos)}</span>`;
            else if (a.multa_status === 'pendente') multa = `<span class="badge off">Multa em aberto ${moneyBR(a.multa_centavos)}</span>`;
            else if (a.multa_status === 'paga') multa = `<span class="badge on">Multa paga ${moneyBR(a.multa_centavos)}</span>`;
            else if (a.multa_status === 'dispensada') multa = '<span class="badge">Multa dispensada</span>';
            return `<div class="item-card ${late ? 'late' : ''} ${a.status === 'devolvido' && a.multa_status !== 'pendente' ? 'inactive' : ''}">
                ${foneThumb(a.fone)}
                <div class="item-info">
                    <h3>${escapeHtml(fone)} · ${escapeHtml(a.cliente?.nome || '')}</h3>
                    <div class="item-meta">
                        <span class="badge ${cls}">${label}</span>
                        <span>${escapeHtml(a.plano_nome)} · ${moneyBR(a.valor_centavos)}</span>
                        ${wa ? `<a href="${wa}" target="_blank" rel="noopener">WhatsApp ${escapeHtml(formatPhone(a.cliente.celular))}</a>` : ''}
                        ${a.status === 'ativo' ? `<span>até ${fmtWhen(a.fim)}</span><span class="time" data-rent-fim="${escapeHtml(a.fim)}">${fmtLeft(Date.parse(a.fim) - Date.now())}</span>` : ''}
                        ${a.status === 'devolvido' ? `<span>devolvido ${fmtWhen(a.devolvido_em)} (${a.devolvido_por === 'academia' ? 'pela academia' : 'pelo cliente'})</span>` : ''}
                        ${multa}
                    </div>
                </div>
                <div class="item-actions">
                    ${a.status === 'ativo' ? `<button class="btn btn-primary btn-sm" data-action="back" data-id="${a.id}">Marcar devolvido</button>` : ''}
                    ${a.multa_status === 'pendente' ? `<button class="btn btn-ghost btn-sm" data-action="waive" data-id="${a.id}">Dispensar multa</button>` : ''}
                </div>
            </div>`;
        }).join('');
    }

    function renderStats(r, teste) {
        $('#fonesStats').innerHTML = `
            <div class="stat"><small>Faturado hoje</small><b>${moneyBR(r.hoje_centavos)}</b></div>
            <div class="stat"><small>Faturado no mês</small><b>${moneyBR(r.mes_centavos)}</b></div>
            <div class="stat"><small>Em uso agora</small><b>${r.ativos}</b></div>
            <div class="stat ${r.atrasados ? 'alert' : ''}"><small>Atrasados</small><b>${r.atrasados}</b></div>`;
        $('#fonesTeste').hidden = !teste;
    }

    /** Quadro "Mercado Pago": mostra se está ligado e o endereço que vai no painel do Mercado Pago. */
    let sysCarregado = false;
    async function loadSistema() {
        if (sysCarregado) return;
        try {
            const s = await api('/api/admin/fones-sistema');
            sysCarregado = true;
            if (s.teste) return;
            const el = $('#sysCard');
            el.hidden = false;
            el.innerHTML = `<div class="sys-head"><span class="sys-dot"></span><b>Mercado Pago conectado</b><small>cobrança real · Pix e cartão</small></div>
                <div class="sys-row"><span>Aviso de pagamento (webhook)</span>${s.webhook_url
                    ? `<code>${escapeHtml(s.webhook_url)}</code><button class="btn btn-ghost btn-sm" data-copy="${escapeHtml(s.webhook_url)}">Copiar</button>`
                    : '<em>Defina APP_URL (https) no servidor para o Mercado Pago avisar na hora.</em>'}</div>
                <div class="sys-row"><span>Assinatura do aviso</span>${s.webhook_assinado ? '<b class="ok">Conferida ✓</b>' : '<em>Coloque MP_WEBHOOK_SECRET no servidor (mais seguro).</em>'}</div>
                <div class="sys-row"><span>Reserva do fone no Pix</span><b>${s.reserva_min} min</b></div>`;
            el.querySelector('[data-copy]')?.addEventListener('click', async (e) => {
                try { await navigator.clipboard.writeText(e.currentTarget.dataset.copy); toast('Endereço copiado'); } catch { toast('Copie manualmente', 'error'); }
            });
        } catch { /* painel continua sem o quadro */ }
    }

    async function loadRentals() {
        loadSistema();
        try {
            const [data, lista] = await Promise.all([api('/api/admin/fones-alugueis'), api('/api/admin/fones')]);
            rentals = data.alugueis;
            fones = lista;
            renderStats(data.resumo, data.teste);
            renderRentals();
        } catch (err) {
            $('#rentList').innerHTML = `<p class="empty">${escapeHtml(err.message)}</p>`;
        }
    }
    $('#rentReload').addEventListener('click', (e) => withButton(e.target, '...', loadRentals));
    $('#rentList').addEventListener('click', (e) => {
        const btn = e.target.closest('button[data-action]');
        if (!btn) return;
        if (btn.dataset.action === 'cadastrar') { switchTab('fones'); irParaCadastro(); return; }
        const a = rentals.find((x) => x.id === Number(btn.dataset.id));
        if (!a) return;
        if (btn.dataset.action === 'back') {
            const multa = a.multa_centavos ? `\n\nAtraso: multa de ${moneyBR(a.multa_centavos)} (cobrada no cartão salvo, se houver).` : '';
            if (!confirm(`Confirmar que ${a.cliente?.nome} devolveu o ${a.fone?.marca} ${a.fone?.modelo}?${multa}`)) return;
            withButton(btn, '...', async () => {
                const r = await api(`/api/admin/fones-alugueis/${a.id}/devolver`, { method: 'POST' });
                toast(r.multa_status === 'pendente' ? 'Devolvido. Multa ficou em aberto (cliente sem cartão salvo).' : 'Devolvido');
                await Promise.all([loadRentals(), loadFones()]);
            });
        }
        if (btn.dataset.action === 'waive') {
            if (!confirm(`Dispensar a multa de ${moneyBR(a.multa_centavos)} de ${a.cliente?.nome}?`)) return;
            withButton(btn, '...', async () => {
                await api(`/api/admin/fones-alugueis/${a.id}/dispensar-multa`, { method: 'POST' });
                toast('Multa dispensada');
                await loadRentals();
            });
        }
    });
    // relógio dos aluguéis + atualização automática enquanto a aba estiver aberta
    setInterval(() => {
        if ($('#tab-alugueis').hidden) return;
        $$('[data-rent-fim]').forEach((el) => {
            const ms = Date.parse(el.dataset.rentFim) - Date.now();
            el.textContent = fmtLeft(ms);
            el.closest('.item-card').classList.toggle('late', ms < 0);
        });
    }, 1000);
    setInterval(() => { if (!$('#tab-alugueis').hidden && !document.hidden) loadRentals(); }, 30000);

    // ----- Cadastro de fones -----
    const fForm = $('#foneForm');
    let fones = [];
    let editingFone = null;

    function resetFoneForm() {
        editingFone = null;
        fForm.reset();
        $('#foneAtivo').checked = true;
        $('#foneCor').value = '#1a1a1e';
        $('#foneFormTitle').textContent = 'Cadastrar fone';
        $('#foneEditBadge').hidden = true;
        $('#foneSubmit').textContent = 'Cadastrar';
        $('#foneCancel').hidden = true;
        $('#foneRemoveFotoWrap').hidden = true;
        $('#foneRemoveModelo3dWrap').hidden = true;
        $('#foneModelo3dAtual').hidden = true;
        showPreview($('#fonePreview'), '');
        renderFones();
    }
    function editFone(id) {
        editingFone = fones.find((f) => f.id === id);
        if (!editingFone) return;
        $('#foneMarca').value = editingFone.marca;
        $('#foneModelo').value = editingFone.modelo;
        $('#foneCodigo').value = editingFone.codigo;
        $('#foneOrdem').value = editingFone.ordem ?? 0;
        $('#foneDescricao').value = editingFone.descricao || '';
        $('#foneTipo').value = editingFone.tipo || 'cabeca';
        $('#foneCor').value = editingFone.cor || '#1a1a1e';
        $('#foneAtivo').checked = Boolean(editingFone.ativo);
        $('#foneFoto').value = '';
        $('#foneRemoveFoto').checked = false;
        $('#foneRemoveFotoWrap').hidden = !editingFone.foto_url;
        $('#foneModelo3d').value = '';
        $('#foneRemoveModelo3d').checked = false;
        $('#foneRemoveModelo3dWrap').hidden = !editingFone.modelo3d_url;
        $('#foneModelo3dAtual').hidden = !editingFone.modelo3d_url;
        $('#foneModelo3dAtual').textContent = editingFone.modelo3d_url ? '✓ Este fone já tem modelo 3D real. Envie outro para trocar.' : '';
        showPreview($('#fonePreview'), editingFone.foto_url);
        $('#foneFormTitle').textContent = 'Editar fone';
        $('#foneEditBadge').hidden = false;
        $('#foneSubmit').textContent = 'Salvar';
        $('#foneCancel').hidden = false;
        renderFones();
        fForm.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
    function renderFones() {
        const list = $('#foneList');
        $('#foneCount').textContent = fones.length ? `${fones.length}` : '';
        if (!fones.length) {
            list.innerHTML = `<div class="empty"><b>Nenhum fone cadastrado ainda.</b><br>
                Cadastre cada fone com um código (ex.: FONE01) e imprima o QR para colar nele.<br>
                <button class="btn btn-primary btn-sm" data-action="novo" style="margin-top:0.9rem">+ Cadastrar o primeiro fone</button></div>`;
            return;
        }
        list.innerHTML = fones.map((f) => `
            <div class="item-card ${f.ativo ? '' : 'inactive'} ${editingFone?.id === f.id ? 'editing' : ''}">
                ${foneThumb(f)}
                <div class="item-info">
                    <h3>${escapeHtml(f.marca)} ${escapeHtml(f.modelo)}</h3>
                    <div class="item-meta">
                        <span>Código <b>${escapeHtml(f.codigo)}</b></span>
                        <span><i class="swatch" style="background:${escapeHtml(f.cor || '#1a1a1e')}"></i>${f.tipo === 'ouvido' ? 'De ouvido (estojo)' : 'De cabeça'}</span>
                        ${f.modelo3d_url ? '<span class="badge on">3D real</span>' : ''}
                        ${f.descricao ? `<span>${escapeHtml(f.descricao)}</span>` : ''}
                        ${!f.ativo ? '<span class="badge off">Fora de uso</span>'
                            : f.disponivel ? '<span class="badge on">Livre</span>'
                                : `<span class="badge wait">${f.livre_em ? `Alugado até ${fmtWhen(f.livre_em)}` : 'Reservado (Pix)'}</span>`}
                    </div>
                </div>
                <div class="item-actions">
                    <button class="btn btn-ghost btn-sm" data-action="qr" data-id="${f.id}">QR</button>
                    <button class="btn btn-ghost btn-sm" data-action="toggle" data-id="${f.id}">${f.ativo ? 'Tirar de uso' : 'Pôr em uso'}</button>
                    <button class="btn btn-ghost btn-sm" data-action="edit" data-id="${f.id}">Editar</button>
                    <button class="btn btn-danger btn-sm" data-action="delete" data-id="${f.id}">Excluir</button>
                </div>
            </div>`).join('');
    }
    async function loadFones() {
        try {
            fones = await api('/api/admin/fones');
            renderFones();
        } catch (err) {
            $('#foneList').innerHTML = `<p class="empty">${escapeHtml(err.message)}</p>`;
        }
    }
    $('#foneFoto').addEventListener('change', () => previewFile($('#foneFoto'), $('#fonePreview')));
    $('#foneCancel').addEventListener('click', resetFoneForm);
    fForm.addEventListener('submit', (e) => {
        e.preventDefault();
        const fd = new FormData();
        fd.append('marca', $('#foneMarca').value);
        fd.append('modelo', $('#foneModelo').value);
        fd.append('codigo', $('#foneCodigo').value);
        fd.append('ordem', $('#foneOrdem').value || '0');
        fd.append('descricao', $('#foneDescricao').value);
        fd.append('tipo', $('#foneTipo').value);
        fd.append('cor', $('#foneCor').value);
        fd.append('ativo', $('#foneAtivo').checked ? '1' : '0');
        if ($('#foneFoto').files[0]) fd.append('foto', $('#foneFoto').files[0]);
        if ($('#foneRemoveFoto').checked) fd.append('removerFoto', '1');
        if ($('#foneModelo3d').files[0]) fd.append('modelo3d', $('#foneModelo3d').files[0]);
        if ($('#foneRemoveModelo3d').checked) fd.append('removerModelo3d', '1');
        withButton($('#foneSubmit'), $('#foneModelo3d').files[0] ? 'Enviando 3D...' : 'Salvando...', async () => {
            if (editingFone) await api(`/api/admin/fones/${editingFone.id}`, { method: 'PUT', body: fd });
            else await api('/api/admin/fones', { method: 'POST', body: fd });
            toast(editingFone ? 'Fone atualizado' : 'Fone cadastrado. Imprima o QR dele!');
            resetFoneForm();
            await loadFones();
        });
    });
    $('#foneList').addEventListener('click', (e) => {
        const btn = e.target.closest('button[data-action]');
        if (!btn) return;
        if (btn.dataset.action === 'novo') return irParaCadastro();
        const f = fones.find((x) => x.id === Number(btn.dataset.id));
        if (!f) return;
        if (btn.dataset.action === 'edit') return editFone(f.id);
        if (btn.dataset.action === 'qr') return abrirQr(f);
        if (btn.dataset.action === 'toggle') {
            return withButton(btn, '...', async () => {
                await api(`/api/admin/fones/${f.id}`, { method: 'PUT', body: { ativo: f.ativo ? 0 : 1 } });
                await loadFones();
            });
        }
        if (btn.dataset.action === 'delete') {
            if (!confirm(`Excluir o ${f.marca} ${f.modelo}? Se ele já foi alugado, só sai de uso (o histórico fica).`)) return;
            withButton(btn, '...', async () => {
                const r = await api(`/api/admin/fones/${f.id}`, { method: 'DELETE' });
                toast(r.message);
                if (editingFone?.id === f.id) resetFoneForm();
                await loadFones();
            });
        }
    });

    function irParaCadastro() {
        resetFoneForm();
        fForm.scrollIntoView({ behavior: 'smooth', block: 'start' });
        $('#foneMarca').focus();
    }

    // ----- QR de cada fone: ver, baixar (PNG/SVG) e imprimir etiqueta -----
    function baixar(nome, blob) {
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = nome;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    }
    function qrPng(text, px = 1024) {
        const qr = window.qrcode(0, 'M');
        qr.addData(text);
        qr.make();
        const n = qr.getModuleCount();
        const margem = 4;
        const cel = Math.floor(px / (n + margem * 2));
        const lado = cel * (n + margem * 2);
        const c = document.createElement('canvas');
        c.width = c.height = lado;
        const g = c.getContext('2d');
        g.fillStyle = '#fff';
        g.fillRect(0, 0, lado, lado);
        g.fillStyle = '#000';
        for (let r = 0; r < n; r++) for (let k = 0; k < n; k++) if (qr.isDark(r, k)) g.fillRect((k + margem) * cel, (r + margem) * cel, cel, cel);
        return new Promise((res) => c.toBlob(res, 'image/png'));
    }

    /** Janela do QR: ver, imprimir, baixar PNG/SVG e copiar o link. */
    function janelaQr({ titulo, destaque, url, arquivo, aviso = '', imprimirLabel, imprimir }) {
        const m = document.createElement('div');
        m.className = 'qr-modal';
        m.innerHTML = `<div class="qr-modal-box" role="dialog" aria-modal="true" aria-label="${escapeHtml(titulo)}">
                <button class="qr-close" data-q="fechar" aria-label="Fechar">✕</button>
                <h3>${escapeHtml(titulo)}</h3>
                <div class="qr-code-big">${escapeHtml(destaque)}</div>
                <div class="qr-img">${qrSvg(url)}</div>
                <a class="qr-url" href="${escapeHtml(url)}" target="_blank" rel="noopener">${escapeHtml(url)}</a>
                ${aviso ? `<p class="qr-warn">${escapeHtml(aviso)}</p>` : ''}
                <div class="qr-actions">
                    <button class="btn btn-primary btn-sm" data-q="imprimir">🖨 ${escapeHtml(imprimirLabel)}</button>
                    <button class="btn btn-ghost btn-sm" data-q="png">Baixar PNG</button>
                    <button class="btn btn-ghost btn-sm" data-q="svg">Baixar SVG</button>
                    <button class="btn btn-ghost btn-sm" data-q="copiar">Copiar link</button>
                </div>
            </div>`;
        const fechar = () => { m.remove(); document.removeEventListener('keydown', esc); };
        const esc = (e) => { if (e.key === 'Escape') fechar(); };
        document.addEventListener('keydown', esc);
        m.addEventListener('click', async (e) => {
            if (e.target === m) return fechar();
            const q = e.target.closest('[data-q]')?.dataset.q;
            if (q === 'fechar') fechar();
            if (q === 'imprimir') imprimir();
            if (q === 'svg') baixar(`${arquivo}.svg`, new Blob([qrSvg(url)], { type: 'image/svg+xml' }));
            if (q === 'png') baixar(`${arquivo}.png`, await qrPng(url));
            if (q === 'copiar') {
                try { await navigator.clipboard.writeText(url); toast('Link copiado'); } catch { toast('Copie manualmente', 'error'); }
            }
        });
        document.body.appendChild(m);
        m.querySelector('[data-q="imprimir"]').focus();
    }

    // QR de um fone: abre direto nele
    async function abrirQr(f) {
        const base = await appBase();
        janelaQr({
            titulo: `${f.marca} ${f.modelo}`, destaque: f.codigo, url: foneUrl(base, f.codigo), arquivo: `qr-${f.codigo}`,
            aviso: f.ativo ? '' : 'Este fone está fora de uso: o QR abre o app, mas ele não aparece para alugar.',
            imprimirLabel: 'Imprimir etiqueta', imprimir: () => printFoneQrs([f]),
        });
    }

    // QR do site: abre a página inicial e a pessoa escolhe o fone (placa do balcão, espelho, catraca...)
    async function abrirQrSite() {
        const base = await appBase();
        janelaQr({
            titulo: 'Site GymPulse: página inicial', destaque: hostDe(base), url: base, arquivo: 'qr-gympulse-site',
            imprimirLabel: 'Imprimir cartaz', imprimir: printSiteQr,
        });
    }

    async function printSiteQr() {
        const w = window.open('', '_blank');
        if (!w) { toast('Libere pop-ups para imprimir', 'error'); return; }
        const base = await appBase();
        const logo = new URL('../img/logo.svg', location.href).href;
        w.document.write(`<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><title>QR do site - GymPulse</title>
            <style>
                @page { size: A5; margin: 10mm; }
                * { box-sizing: border-box; margin: 0; }
                body { font-family: Arial, Helvetica, sans-serif; color: #111; text-align: center; }
                .head { display: flex; align-items: center; gap: 3mm; justify-content: center; }
                .head img { width: 14mm; height: 14mm; border-radius: 3mm; }
                .head b { font-size: 24px; letter-spacing: 2px; }
                h1 { font-size: 30px; margin: 6mm 0 2mm; text-transform: uppercase; }
                h1 span { color: #B3191C; }
                .qr { width: 90mm; margin: 5mm auto; padding: 3mm; border: 2px solid #111; border-radius: 4mm; }
                .qr svg { width: 100%; height: auto; display: block; }
                .host { font-size: 20px; font-weight: 900; }
                p { font-size: 13px; color: #444; margin-top: 3mm; }
            </style></head><body>
            <div class="head"><img src="${logo}" alt=""><b>GYMPULSE</b></div>
            <h1>Esqueceu o fone? <span>Alugue aqui.</span></h1>
            <div class="qr">${qrSvg(base)}</div>
            <div class="host">${escapeHtml(hostDe(base))}</div>
            <p>Aponte a câmera · escolha o fone e o tempo · pague no Pix ou cartão</p>
            <script>window.onload = () => setTimeout(() => window.print(), 300);<\/script></body></html>`);
        w.document.close();
    }

    async function printFoneQrs(list) {
        if (!list.length) { toast('Nenhum fone em uso para imprimir', 'error'); return; }
        const w = window.open('', '_blank');
        if (!w) { toast('Libere pop-ups para imprimir', 'error'); return; }
        const base = await appBase();
        const host = escapeHtml(hostDe(base));
        const logo = new URL('../img/logo.svg', location.href).href;
        const labels = list.map((f) => `<div class="label">
                <div class="head"><img src="${logo}" alt=""><div><b>GYMPULSE</b><small>Alugue este fone</small></div></div>
                <div class="qr">${qrSvg(foneUrl(base, f.codigo))}</div>
                <div class="name">${escapeHtml(f.marca)} ${escapeHtml(f.modelo)}</div>
                <div class="code">${escapeHtml(f.codigo)}</div>
                <div class="host">${host}</div>
                <p>Aponte a câmera · escolha o tempo · pague no Pix ou cartão</p>
            </div>`).join('');
        w.document.write(`<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><title>QR dos fones - GymPulse</title>
            <style>
                @page { size: A4; margin: 10mm; }
                * { box-sizing: border-box; margin: 0; }
                body { font-family: Arial, Helvetica, sans-serif; color: #111; }
                .grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 6mm; }
                .label { border: 2px solid #111; border-radius: 10px; padding: 4mm; text-align: center; break-inside: avoid; }
                .head { display: flex; align-items: center; gap: 2mm; justify-content: center; margin-bottom: 2mm; }
                .head img { width: 11mm; height: 11mm; border-radius: 2.5mm; }
                .head b { display: block; font-size: 13px; letter-spacing: 1px; text-align: left; }
                .head small { display: block; font-size: 10px; color: #B3191C; font-weight: bold; text-transform: uppercase; text-align: left; }
                .qr svg { width: 100%; height: auto; display: block; }
                .name { font-weight: bold; font-size: 13px; margin-top: 1mm; }
                .code { font-size: 18px; font-weight: 900; letter-spacing: 2px; }
                .host { font-size: 12px; font-weight: bold; }
                p { font-size: 9px; color: #555; margin-top: 1mm; }
            </style></head><body><div class="grid">${labels}</div>
            <script>window.onload = () => setTimeout(() => window.print(), 300);<\/script></body></html>`);
        w.document.close();
    }
    $('#fonePrintAll').addEventListener('click', () => printFoneQrs(fones.filter((f) => f.ativo)));
    $('#qrSiteBtn').addEventListener('click', abrirQrSite);
    $('#qrFonesBtn').addEventListener('click', () => (fones.length ? $('#foneList').scrollIntoView({ behavior: 'smooth', block: 'start' }) : irParaCadastro()));

    // ----- Planos -----
    let plans = [];
    const UNITS = { min: 1, h: 60, d: 1440 };
    const bestUnit = (min) => (min % 1440 === 0 ? 'd' : min % 60 === 0 ? 'h' : 'min');

    function planRow(p = {}) {
        const unit = p.minutos ? bestUnit(p.minutos) : 'h';
        return `<form class="plan-row" data-plan="${p.id || ''}">
            <div><label>Nome</label><input type="text" name="nome" value="${escapeHtml(p.nome || '')}" placeholder="1 hora" required></div>
            <div><label>Duração</label><input type="number" name="qtd" min="1" value="${p.minutos ? p.minutos / UNITS[unit] : 1}" required></div>
            <div><label>Unidade</label><select name="unidade">
                <option value="min" ${unit === 'min' ? 'selected' : ''}>minutos</option>
                <option value="h" ${unit === 'h' ? 'selected' : ''}>horas</option>
                <option value="d" ${unit === 'd' ? 'selected' : ''}>dias</option></select></div>
            <div><label>Preço (R$)</label><input type="text" name="preco" inputmode="decimal" value="${p.preco_centavos ? centsInput(p.preco_centavos) : ''}" placeholder="5,00" required></div>
            <div class="row-actions">
                <button class="btn btn-primary btn-sm" type="submit">Salvar</button>
                <button class="btn btn-danger btn-sm" type="button" data-plan-del>✕</button>
            </div>
        </form>`;
    }
    function renderPlans() {
        $('#planList').innerHTML = plans.length ? plans.map(planRow).join('') : '<p class="empty">Nenhum plano. Adicione pelo menos um.</p>';
    }
    async function loadPlans() {
        try {
            plans = await api('/api/admin/fones-planos');
            renderPlans();
        } catch (err) {
            $('#planList').innerHTML = `<p class="empty">${escapeHtml(err.message)}</p>`;
        }
    }
    $('#planAdd').addEventListener('click', () => {
        if (!plans.length) $('#planList').innerHTML = '';
        $('#planList').insertAdjacentHTML('beforeend', planRow());
        $('#planList').lastElementChild.querySelector('input').focus();
    });
    $('#planList').addEventListener('submit', (e) => {
        e.preventDefault();
        const form = e.target;
        const preco = parseMoney(form.preco.value);
        if (!(preco >= 100)) { toast('Preço inválido (mínimo R$ 1,00)', 'error'); return; }
        const body = {
            nome: form.nome.value,
            minutos: Number(form.qtd.value) * UNITS[form.unidade.value],
            preco_centavos: preco,
            ordem: [...$('#planList').children].indexOf(form),
        };
        withButton(form.querySelector('[type=submit]'), '...', async () => {
            const id = form.dataset.plan;
            if (id) await api(`/api/admin/fones-planos/${id}`, { method: 'PUT', body });
            else await api('/api/admin/fones-planos', { method: 'POST', body });
            toast('Plano salvo');
            await loadPlans();
        });
    });
    $('#planList').addEventListener('click', (e) => {
        const btn = e.target.closest('[data-plan-del]');
        if (!btn) return;
        const form = btn.closest('form');
        if (!form.dataset.plan) { form.remove(); return; }
        if (!confirm(`Remover o plano "${form.nome.value}"? Aluguéis já feitos não mudam.`)) return;
        withButton(btn, '...', async () => {
            await api(`/api/admin/fones-planos/${form.dataset.plan}`, { method: 'DELETE' });
            await loadPlans();
        });
    });

    // ----- Regra de atraso -----
    async function loadFineConfig() {
        try {
            const c = await api('/api/admin/fones-config');
            $('#fineHora').value = centsInput(c.multa_hora_centavos);
            $('#fineTol').value = c.tolerancia_min;
        } catch (err) { toast(err.message, 'error'); }
    }
    $('#fineForm').addEventListener('submit', (e) => {
        e.preventDefault();
        const multa = parseMoney($('#fineHora').value);
        if (!(multa >= 0)) { toast('Valor da multa inválido', 'error'); return; }
        withButton(e.target.querySelector('[type=submit]'), 'Salvando...', async () => {
            await api('/api/admin/fones-config', { method: 'PUT', body: { multa_hora_centavos: multa, tolerancia_min: Number($('#fineTol').value) } });
            toast('Regra de atraso salva');
        });
    });

    loaders.alugueis = loadRentals;
    loaders.fones = loadFones;
    loaders.planos = () => Promise.all([loadPlans(), loadFineConfig()]);


    // ==================== Conta ====================
    $('#passwordForm').addEventListener('submit', (e) => {
        e.preventDefault();
        const newPassword = $('#newPassword').value;
        if (newPassword !== $('#confirmPassword').value) { toast('As senhas novas não conferem', 'error'); return; }
        withButton(e.target.querySelector('[type=submit]'), 'Salvando...', async () => {
            await api('/api/auth/password', { method: 'PUT', body: { currentPassword: $('#currentPassword').value, newPassword } });
            e.target.reset();
            toast('Senha alterada!');
        });
    });

    // ==================== Login ====================
    function showLogin() {
        $('#panelView').hidden = true;
        $('#loginView').hidden = false;
        $('#loginUser').focus();
    }
    function showPanel() {
        $('#loginView').hidden = true;
        $('#panelView').hidden = false;
        $('#who').textContent = getSession()?.user?.username ? `Olá, ${getSession().user.username}` : '';
        let initial = 'alugueis';
        try { initial = sessionStorage.getItem('fonesTab') || 'alugueis'; } catch { /* ignore */ }
        if (!$(`#tab-${initial}`)) initial = 'alugueis';
        switchTab(initial);
    }
    $('#loginForm').addEventListener('submit', (e) => {
        e.preventDefault();
        withButton($('#loginBtn'), 'Entrando...', async () => {
            const r = await api('/api/auth/login', { method: 'POST', body: { username: $('#loginUser').value, password: $('#loginPass').value } });
            setSession(r);
            $('#loginPass').value = '';
            showPanel();
        });
    });
    $('#logoutBtn').addEventListener('click', () => { clearSession(); showLogin(); });

    if (getSession()?.token) {
        showPanel();
        api('/api/auth/me').catch(() => {});
    } else {
        showLogin();
    }
})();
