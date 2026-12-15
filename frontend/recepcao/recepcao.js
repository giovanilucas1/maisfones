/* GymPulse · Recepção ao vivo
   TV ou tablet no balcão: cada fone com o 3D, quem está com ele e quanto falta.
   Quando alguém paga, aparece "LIBERADO!" com som; quando atrasa, o card pisca em vermelho.
   Tocar num fone em uso dá baixa na devolução. Usa o login do painel (mesmo navegador). */
(() => {
    'use strict';

    const $ = (s, el = document) => el.querySelector(s);
    const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
    const money = (c) => (c / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
    const pad = (n) => String(n).padStart(2, '0');
    const hora = (iso) => { const d = new Date(iso); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };
    const SESSAO = 'maisFonesAdmin';

    function relogio(ms) {
        const s = Math.floor(Math.abs(ms) / 1000);
        const d = Math.floor(s / 86400);
        const h = Math.floor((s % 86400) / 3600);
        const m = Math.floor((s % 3600) / 60);
        if (d > 0) return `${d}d ${pad(h)}h`;
        if (h > 0) return `${h}:${pad(m)}:${pad(s % 60)}`;
        return `${pad(m)}:${pad(s % 60)}`;
    }

    const token = () => { try { return JSON.parse(localStorage.getItem(SESSAO))?.token; } catch { return null; } };
    async function api(path, { method = 'GET' } = {}) {
        const headers = { Authorization: `Bearer ${token()}` };
        if (window.DemoAPI?.ativo) return window.DemoAPI.call(method, path, null, headers);
        const res = await fetch(new URL(`..${path}`, location.href), { method, headers });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw Object.assign(new Error(data.message || `Erro ${res.status}`), { status: res.status });
        return data;
    }

    // ==================== Som (sintetizado, sem arquivos) ====================
    let audio = null;
    let somLigado = localStorage.getItem('gpRecepcaoSom') !== '0';
    function tocar(notas, tipo = 'triangle') {
        if (!somLigado || !audio) return;
        const t0 = audio.currentTime;
        notas.forEach(([freq, ini, dur]) => {
            const o = audio.createOscillator();
            const g = audio.createGain();
            o.type = tipo;
            o.frequency.value = freq;
            g.gain.setValueAtTime(0.0001, t0 + ini);
            g.gain.exponentialRampToValueAtTime(0.35, t0 + ini + 0.02);
            g.gain.exponentialRampToValueAtTime(0.0001, t0 + ini + dur);
            o.connect(g).connect(audio.destination);
            o.start(t0 + ini);
            o.stop(t0 + ini + dur + 0.05);
        });
    }
    const somLiberado = () => tocar([[523.25, 0, 0.25], [659.25, 0.12, 0.25], [783.99, 0.24, 0.3], [1046.5, 0.38, 0.6]]);
    const somDevolvido = () => tocar([[783.99, 0, 0.2], [523.25, 0.14, 0.35]], 'sine');
    const somAtraso = () => tocar([[880, 0, 0.18], [660, 0.22, 0.18], [880, 0.44, 0.18], [660, 0.66, 0.3]], 'square');
    function syncSom() { $('#btnSom').textContent = somLigado ? '🔊' : '🔇'; }

    // ==================== Estado ====================
    let dados = null;
    let seq = 0;
    let offset = 0; // relógio do servidor - relógio da TV
    const agora = () => Date.now() + offset;
    const atrasadosAvisados = new Set();
    let fotos = {};
    let primeiro = true;

    function estadoDo(f) {
        const a = f.aluguel;
        if (!a) return { cls: 'livre' };
        if (a.status === 'aguardando') return { cls: 'pix' };
        const rest = Date.parse(a.fim) - agora();
        const tol = (dados.tolerancia_min || 0) * 60000;
        if (rest < 0) return { cls: rest < -tol ? 'atraso' : 'uso quase', rest };
        return { cls: rest < 10 * 60000 ? 'uso quase' : 'uso', rest };
    }

    function tileHtml(f, i) {
        const a = f.aluguel;
        const st = estadoDo(f);
        const foto = fotos[f.id] ? `<img src="${fotos[f.id]}" alt="">` : '<span class="ph">🎧</span>';
        let estado;
        if (!a) {
            estado = `<span class="selo">Livre</span><div class="tempo">Disponível</div><div class="sub">Pronto para alugar pelo QR</div>`;
        } else if (a.status === 'aguardando') {
            estado = `<span class="selo">Aguardando Pix</span><div class="tempo" data-reserva="${esc(a.reservado_ate)}">--:--</div><div class="sub"><b>${esc(a.cliente)}</b> está pagando</div>`;
        } else {
            const total = Date.parse(a.fim) - Date.parse(a.inicio);
            estado = `<span class="selo">${st.cls === 'atraso' ? 'Atrasado' : 'Em uso'}</span>
                <div class="tempo" data-fim="${esc(a.fim)}">--:--</div>
                <div class="sub"><b>${esc(a.cliente)}</b> · ${esc(a.plano_nome)} · até ${hora(a.fim)}</div>
                <div class="sub multa" data-multa></div>
                <div class="barra"><i data-barra data-total="${total}" data-fim2="${esc(a.fim)}"></i></div>
                <span class="toque">Toque para dar baixa</span>`;
        }
        return `<button class="tile ${st.cls}" data-id="${f.id}" style="animation-delay:${primeiro ? i * 70 : 0}ms">
            <span class="codigo">${esc(f.codigo)}</span>
            <div class="foto">${foto}</div>
            <div><div class="marca-f">${esc(f.marca)}</div><div class="modelo">${esc(f.modelo)}</div></div>
            <div class="estado">${estado}</div>
        </button>`;
    }

    function desenhar() {
        const g = $('#grade');
        g.classList.toggle('poucos', dados.fones.length > 0 && dados.fones.length <= 4);
        g.innerHTML = dados.fones.length ? dados.fones.map(tileHtml).join('') : '<p class="sub vazio">Nenhum fone cadastrado ainda.<br><a class="link" href="../admin/" target="_blank" rel="noopener">Cadastre os fones no painel →</a></p>';
        primeiro = false;
        const livres = dados.fones.filter((f) => !f.aluguel).length;
        $('#kLivres').textContent = livres;
        $('#kUso').textContent = dados.fones.length - livres;
        $('#kHoje').textContent = money(dados.hoje_centavos);
        tick();
    }

    function tick() {
        const t = agora();
        const d = new Date(t);
        $('#relogio').textContent = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
        if (!dados) return;
        document.querySelectorAll('[data-fim]').forEach((el) => {
            const rest = Date.parse(el.dataset.fim) - t;
            el.textContent = rest < 0 ? `+${relogio(rest)}` : relogio(rest);
        });
        document.querySelectorAll('[data-reserva]').forEach((el) => {
            const rest = Date.parse(el.dataset.reserva) - t;
            el.textContent = rest > 0 ? relogio(rest) : '0:00';
        });
        document.querySelectorAll('[data-barra]').forEach((el) => {
            const rest = Date.parse(el.dataset.fim2) - t;
            el.style.width = `${Math.max(0, Math.min(100, (rest / Number(el.dataset.total)) * 100))}%`;
        });
        // virou atraso agora? muda o card e toca o alerta
        for (const f of dados.fones) {
            const st = estadoDo(f);
            const el = document.querySelector(`.tile[data-id="${f.id}"]`);
            if (!el) continue;
            const cls = `tile ${st.cls}`;
            if (el.className !== cls) el.className = cls;
            if (st.cls === 'atraso') {
                const m = Math.floor((-st.rest / 60000));
                const multa = Math.ceil(m / 60) * (dados.multa_hora_centavos || 0);
                const mEl = el.querySelector('[data-multa]');
                if (mEl) mEl.textContent = `Multa até agora: ${money(multa)}`;
                if (!atrasadosAvisados.has(f.aluguel.id)) {
                    atrasadosAvisados.add(f.aluguel.id);
                    if (!primeiroCiclo) {
                        somAtraso();
                        banner({ ruim: true, kicker: 'Atraso', titulo: 'Passou do horário', texto: `<b>${esc(f.aluguel.cliente)}</b> ainda está com o ${esc(f.marca)} ${esc(f.modelo)}` });
                    }
                }
            }
        }
    }
    let primeiroCiclo = true;

    // ==================== Eventos ====================
    const filaBanner = [];
    let bannerAtivo = false;
    function banner(b) {
        filaBanner.push(b);
        if (!bannerAtivo) proximoBanner();
    }
    function proximoBanner() {
        const b = filaBanner.shift();
        const el = $('#banner');
        if (!b) { bannerAtivo = false; el.hidden = true; return; }
        bannerAtivo = true;
        el.className = `banner ${b.ruim ? 'ruim' : ''}`;
        el.innerHTML = `<small>${esc(b.kicker)}</small><h2>${esc(b.titulo)}</h2><p>${b.texto}</p>`;
        el.hidden = false;
        el.style.animation = 'none';
        void el.offsetWidth;
        el.style.animation = '';
        setTimeout(proximoBanner, 4600);
    }

    function feed(e) {
        const lista = $('#feed');
        lista.querySelector('.vazio')?.remove();
        const icone = { pago: '🎧', devolvido: '✅', estorno: '↩️' }[e.tipo] || '•';
        const titulo = e.tipo === 'pago'
            ? ({ aluguel: 'Liberado', renovacao: 'Mais tempo', multa: 'Multa paga' }[e.pagamento_tipo] || 'Pago')
            : e.tipo === 'devolvido' ? 'Devolvido' : 'Estornado';
        const li = document.createElement('li');
        li.innerHTML = `<span class="e">${icone}</span><div><b>${titulo}${e.valor_centavos ? ` · ${money(e.valor_centavos)}` : ''}</b><small>${esc(e.cliente)} · ${esc(e.fone_nome)}</small></div><span class="h">${hora(e.em)}</span>`;
        lista.prepend(li);
        while (lista.children.length > 8) lista.lastChild.remove();
    }

    function tratarEventos(evs) {
        for (const e of evs) {
            feed(e);
            if (primeiroCiclo) continue; // na abertura só preenche a lista
            if (e.tipo === 'pago' && e.pagamento_tipo === 'aluguel') {
                somLiberado();
                banner({ kicker: 'Pagamento aprovado', titulo: 'Liberado!', texto: `Entregue o <b>${esc(e.fone_nome)}</b> para <b>${esc(e.cliente)}</b>` });
            } else if (e.tipo === 'pago' && e.pagamento_tipo === 'renovacao') {
                somLiberado();
                banner({ kicker: 'Mais tempo', titulo: 'Renovado', texto: `<b>${esc(e.cliente)}</b> ficou mais com o ${esc(e.fone_nome)}` });
            } else if (e.tipo === 'devolvido') {
                somDevolvido();
            }
        }
    }

    // ==================== Ciclo ====================
    async function atualizar() {
        try {
            const r = await api(`/api/admin/recepcao?desde=${seq}`);
            offset = Date.parse(r.agora) - Date.now();
            const mudouFones = !dados || JSON.stringify(r.fones.map((f) => [f.id, f.aluguel?.id, f.aluguel?.status, f.aluguel?.fim, f.modelo3d_url, f.cor])) !== JSON.stringify(dados.fones.map((f) => [f.id, f.aluguel?.id, f.aluguel?.status, f.aluguel?.fim, f.modelo3d_url, f.cor]));
            dados = r;
            if (r.seq < seq) seq = 0; // servidor reiniciou
            tratarEventos(r.eventos);
            seq = r.seq;
            if (mudouFones) { desenhar(); carregarFotos(); }
            primeiroCiclo = false;
        } catch (err) {
            if (err.status === 401) return pedirLogin();
            console.warn('Recepção: falha ao atualizar', err.message);
        }
    }

    async function carregarFotos() {
        const faltam = dados.fones.filter((f) => !fotos[f.id] && !f.foto_url);
        dados.fones.filter((f) => f.foto_url && !fotos[f.id]).forEach((f) => { fotos[f.id] = new URL(`..${f.foto_url}`, location.href).href; });
        if (!faltam.length) { desenhar(); return; }
        try {
            const mod = await import('../fone3d.js');
            const r = await mod.snapshots(faltam.map((f) => ({ id: f.id, tipo: f.tipo, cor: f.cor, modelo3d_url: f.modelo3d_url ? new URL(`..${f.modelo3d_url}`, location.href).href : null })), 360);
            Object.assign(fotos, r);
            desenhar();
        } catch { /* sem 3D: fica o ícone */ }
    }

    // Tocar num fone em uso: dar baixa na devolução
    $('#grade').addEventListener('click', (e) => {
        const el = e.target.closest('.tile');
        if (!el) return;
        const f = dados.fones.find((x) => x.id === Number(el.dataset.id));
        if (!f?.aluguel || f.aluguel.status !== 'ativo') return;
        const st = estadoDo(f);
        const m = $('#modal');
        m.innerHTML = `<div class="modal-box"><h3>Dar baixa?</h3>
            <p><b>${esc(f.aluguel.cliente)}</b> devolveu o <b>${esc(f.marca)} ${esc(f.modelo)}</b>?${st.cls === 'atraso' ? '<br>A multa de atraso fica registrada para o cliente pagar.' : ''}</p>
            <div class="acoes"><button class="btn" data-ok>Sim, devolveu</button><button class="btn ghost" data-nao>Cancelar</button></div></div>`;
        m.hidden = false;
        m.querySelector('[data-nao]').onclick = () => { m.hidden = true; };
        m.querySelector('[data-ok]').onclick = async (ev) => {
            ev.currentTarget.disabled = true;
            try {
                await api(`/api/admin/fones-alugueis/${f.aluguel.id}/devolver`, { method: 'POST' });
                m.hidden = true;
                await atualizar();
            } catch (err) {
                m.querySelector('p').textContent = err.message;
            }
        };
    });

    // ==================== Início ====================
    function pedirLogin() {
        $('#gate').hidden = false;
        $('#gateMsg').textContent = 'Para abrir a recepção, entre no painel neste mesmo aparelho e volte aqui.';
        $('#gateBtn').hidden = true;
        $('#gateLogin').hidden = false;
    }

    // QR do balcão: aponta para o endereço público (APP_URL do servidor); sem ele, para este mesmo servidor
    async function desenharQr() {
        let url = new URL('../', location.href).href.replace(/\/?$/, '/');
        try {
            const r = await api('/api/app');
            if (r.app_url) url = `${r.app_url.replace(/\/+$/, '')}/`;
        } catch { /* usa o endereço local */ }
        const qr = window.qrcode(0, 'M');
        qr.addData(url);
        qr.make();
        $('#qr').innerHTML = qr.createSvgTag({ cellSize: 8, margin: 0, scalable: true });
    }

    let wakeLock = null;
    async function manterTelaLigada() {
        try { wakeLock = await navigator.wakeLock?.request('screen'); } catch { /* não suportado */ }
    }
    document.addEventListener('visibilitychange', () => { if (!document.hidden && wakeLock?.released) manterTelaLigada(); });

    $('#btnSom').addEventListener('click', () => {
        somLigado = !somLigado;
        localStorage.setItem('gpRecepcaoSom', somLigado ? '1' : '0');
        audio ||= new AudioContext();
        syncSom();
        if (somLigado) somDevolvido();
    });
    $('#btnTela').addEventListener('click', () => {
        if (document.fullscreenElement) document.exitFullscreen(); else document.documentElement.requestFullscreen?.().catch(() => {});
    });
    $('#gateBtn').addEventListener('click', () => {
        audio ||= new AudioContext(); // o navegador só libera som depois de um toque
        $('#gate').hidden = true;
        document.documentElement.requestFullscreen?.().catch(() => {});
        manterTelaLigada();
        somLiberado();
    });

    syncSom();
    desenharQr();
    if (!token()) pedirLogin();
    else {
        atualizar();
        setInterval(atualizar, 3000);
        setInterval(tick, 1000);
    }
})();
