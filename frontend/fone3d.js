/* Fone 3D (three.js) desenhado por geometria, na cor do modelo cadastrado.
   tipo 'cabeca' → fone de cabeça (arco, hastes, conchas, almofadas)
   tipo 'ouvido' → estojo + 2 fones intra-auriculares (tampa abre e os fones flutuam, tipo AirPods)

   Se o fone tiver modelo3d_url (arquivo .glb enviado no painel), mostra o modelo real no lugar.

   mount(el, fone, {full})  palco interativo: gira sozinho, arrasta para girar; full = tela cheia com zoom
   snapshots(fones, px)     fotos 3D estáticas para os cards (um renderizador só, depois é descartado) */
import * as THREE from './vendor/three/three.module.min.js';
import { OrbitControls } from './vendor/three/OrbitControls.js';
import { RoomEnvironment } from './vendor/three/RoomEnvironment.js';
import { RoundedBoxGeometry } from './vendor/three/RoundedBoxGeometry.js';
import { GLTFLoader } from './vendor/three/GLTFLoader.js';

const GOLD = 0xd6d6d6; // detalhes metálicos (prata)
const RED = 0xfacc15; // amarelo GymPulse (luz de contorno e LED)

// ==================== Materiais ====================
function luminancia(hex) {
    const c = new THREE.Color(hex);
    return 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;
}

function materiais(cor) {
    const claro = luminancia(cor) > 0.55;
    return {
        corpo: new THREE.MeshPhysicalMaterial({ color: cor, roughness: 0.32, metalness: 0.05, clearcoat: 1, clearcoatRoughness: 0.12 }),
        fosco: new THREE.MeshStandardMaterial({ color: new THREE.Color(cor).multiplyScalar(claro ? 0.92 : 0.7), roughness: 0.6 }),
        metal: new THREE.MeshStandardMaterial({ color: GOLD, metalness: 1, roughness: 0.22 }),
        almofada: new THREE.MeshStandardMaterial({ color: claro ? 0xd9d6d0 : 0x111013, roughness: 0.85 }),
        tecido: new THREE.MeshStandardMaterial({ color: 0x0b0b0d, roughness: 1 }),
        olho: new THREE.MeshStandardMaterial({ color: RED, emissive: RED, emissiveIntensity: 1.6, roughness: 0.3 }),
        led: new THREE.MeshStandardMaterial({ color: 0x3fcf7e, emissive: 0x3fcf7e, emissiveIntensity: 2.5 }),
        claro,
    };
}

const sombra = (obj) => { obj.traverse((o) => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } }); return obj; };

// ==================== Fone de cabeça ====================
function foneCabeca(m) {
    const g = new THREE.Group();

    // arco (achatado em z para virar uma faixa)
    const R = 1.06;
    const arco = new THREE.ArcCurve(0, 0.06, R, THREE.MathUtils.degToRad(14), THREE.MathUtils.degToRad(166), false);
    const pts3 = (curve, z = 0) => new THREE.CatmullRomCurve3(curve.getPoints(60).map((p) => new THREE.Vector3(p.x, p.y, z)));
    const faixa = new THREE.Mesh(new THREE.TubeGeometry(pts3(arco), 120, 0.075, 20, false), m.corpo);
    faixa.scale.z = 2.1;
    g.add(faixa);
    // almofada do arco
    const arcoIn = new THREE.ArcCurve(0, 0.06, R - 0.11, THREE.MathUtils.degToRad(48), THREE.MathUtils.degToRad(132), false);
    const pad = new THREE.Mesh(new THREE.TubeGeometry(pts3(arcoIn), 80, 0.06, 16, false), m.almofada);
    pad.scale.z = 2.3;
    g.add(pad);
    // detalhe dourado no topo do arco
    const topo = new THREE.Mesh(new THREE.TubeGeometry(pts3(new THREE.ArcCurve(0, 0.06, R + 0.072, THREE.MathUtils.degToRad(70), THREE.MathUtils.degToRad(110), false)), 30, 0.014, 8, false), m.metal);
    g.add(topo);

    const ladoX = R * Math.cos(THREE.MathUtils.degToRad(14));
    const ladoY = 0.06 + R * Math.sin(THREE.MathUtils.degToRad(14));
    const cupY = -0.58;

    for (const s of [-1, 1]) {
        const lado = new THREE.Group();
        lado.position.x = s * ladoX;

        // haste deslizante (metal)
        const haste = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.035, ladoY - (cupY + 0.47), 16), m.metal);
        haste.position.y = (ladoY + cupY + 0.47) / 2;
        lado.add(haste);
        const capa = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.06, 0.16, 20), m.corpo);
        capa.position.y = ladoY - 0.05;
        lado.add(capa);

        // garfo que segura a concha
        const garfo = new THREE.Mesh(new THREE.TorusGeometry(0.47, 0.03, 12, 48, Math.PI), m.metal);
        garfo.rotation.y = Math.PI / 2;
        garfo.position.y = cupY;
        lado.add(garfo);

        // concha (perfil girado: cilindro baixo com bordas arredondadas)
        const perfil = [];
        const r = 0.44;
        const d = 0.34;
        perfil.push(new THREE.Vector2(0, -d / 2));
        for (let i = 0; i <= 8; i++) {
            const a = (i / 8) * (Math.PI / 2);
            perfil.push(new THREE.Vector2(r - 0.09 + Math.sin(a) * 0.09, -d / 2 + 0.09 - Math.cos(a) * 0.09));
        }
        for (let i = 0; i <= 8; i++) {
            const a = (i / 8) * (Math.PI / 2);
            perfil.push(new THREE.Vector2(r - 0.09 + Math.cos(a) * 0.09, d / 2 - 0.09 + Math.sin(a) * 0.09));
        }
        perfil.push(new THREE.Vector2(0, d / 2));
        const concha = new THREE.Mesh(new THREE.LatheGeometry(perfil, 64), m.corpo);
        concha.rotation.z = Math.PI / 2;
        concha.position.y = cupY;
        lado.add(concha);

        // face externa: anel dourado + olho vermelho
        const anel = new THREE.Mesh(new THREE.TorusGeometry(0.27, 0.022, 16, 64), m.metal);
        anel.rotation.y = Math.PI / 2;
        anel.position.set(s * 0.175, cupY, 0);
        lado.add(anel);
        const disco = new THREE.Mesh(new THREE.CircleGeometry(0.25, 48), m.fosco);
        disco.rotation.y = s * Math.PI / 2;
        disco.position.set(s * 0.172, cupY, 0);
        lado.add(disco);
        const olho = new THREE.Mesh(new THREE.SphereGeometry(0.045, 24, 16), m.olho);
        olho.scale.x = 0.4;
        olho.position.set(s * 0.18, cupY, 0);
        lado.add(olho);

        // almofada e tecido do lado de dentro
        const alm = new THREE.Mesh(new THREE.TorusGeometry(0.34, 0.12, 20, 64), m.almofada);
        alm.rotation.y = Math.PI / 2;
        alm.scale.z = 0.75;
        alm.position.set(-s * 0.2, cupY, 0);
        lado.add(alm);
        const tec = new THREE.Mesh(new THREE.CircleGeometry(0.3, 48), m.tecido);
        tec.rotation.y = -s * Math.PI / 2;
        tec.position.set(-s * 0.19, cupY, 0);
        lado.add(tec);

        g.add(lado);
    }
    g.position.y = 0.2;
    const root = new THREE.Group();
    root.add(sombra(g));
    root.userData.tick = () => {};
    return root;
}

// ==================== Fone de ouvido (estojo, tipo AirPods) ====================
function umFone(m, s) {
    const f = new THREE.Group();
    const cabeca = new THREE.Mesh(new THREE.SphereGeometry(0.2, 40, 28), m.corpo);
    cabeca.scale.set(1, 0.92, 1.12);
    f.add(cabeca);
    const ponteira = new THREE.Mesh(new THREE.SphereGeometry(0.11, 32, 20), m.almofada);
    ponteira.scale.set(0.8, 0.8, 1);
    ponteira.position.set(-s * 0.13, 0.02, 0.05);
    f.add(ponteira);
    const tela = new THREE.Mesh(new THREE.CircleGeometry(0.05, 24), m.tecido);
    tela.position.set(-s * 0.205, 0.02, 0.05);
    tela.rotation.y = -s * Math.PI / 2;
    f.add(tela);
    const haste = new THREE.Mesh(new THREE.CapsuleGeometry(0.058, 0.5, 8, 20), m.corpo);
    haste.position.set(s * 0.02, -0.36, -0.03);
    haste.rotation.z = s * 0.08;
    f.add(haste);
    const ponta = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.06, 0.05, 24), m.metal);
    ponta.position.set(s * 0.043, -0.65, -0.03);
    ponta.rotation.z = s * 0.08;
    f.add(ponta);
    const olho = new THREE.Mesh(new THREE.SphereGeometry(0.02, 16, 12), m.olho);
    olho.position.set(s * 0.15, 0.06, 0.13);
    f.add(olho);
    return sombra(f);
}

function foneOuvido(m, { estatico = false } = {}) {
    const root = new THREE.Group();
    const W = 1.5;
    const D = 0.66;
    const hBase = 0.78;
    const hTampa = 0.36;

    const base = new THREE.Mesh(new RoundedBoxGeometry(W, hBase, D, 6, 0.24), m.corpo);
    base.position.y = -0.75;
    root.add(base);
    // frisos dourados
    const friso = new THREE.Mesh(new THREE.BoxGeometry(W - 0.4, 0.012, 0.012), m.metal);
    friso.position.set(0, -0.75 + hBase / 2 - 0.03, D / 2 + 0.001);
    root.add(friso);
    const led = new THREE.Mesh(new THREE.SphereGeometry(0.025, 16, 12), m.led);
    led.scale.z = 0.4;
    led.position.set(0, -0.62, D / 2 + 0.005);
    root.add(led);
    const dobra = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, 0.36, 20), m.metal);
    dobra.rotation.z = Math.PI / 2;
    dobra.position.set(0, -0.75 + hBase / 2 + 0.02, -D / 2 + 0.03);
    root.add(dobra);

    // tampa articulada na traseira
    const pivo = new THREE.Group();
    pivo.position.set(0, -0.75 + hBase / 2 + 0.01, -D / 2 + 0.06);
    const tampa = new THREE.Mesh(new RoundedBoxGeometry(W, hTampa, D, 6, 0.2), m.corpo);
    tampa.position.set(0, hTampa / 2 - 0.02, D / 2 - 0.06);
    pivo.add(tampa);
    const logo = new THREE.Mesh(new THREE.TorusGeometry(0.1, 0.012, 12, 40), m.metal);
    logo.rotation.x = Math.PI / 2;
    logo.position.set(0, hTampa - 0.015, D / 2 - 0.06);
    pivo.add(logo);
    root.add(pivo);

    const fones = [umFone(m, -1), umFone(m, 1)];
    fones[0].position.set(-0.32, -0.55, 0.05);
    fones[1].position.set(0.32, -0.55, 0.05);
    fones.forEach((f) => root.add(f));

    sombra(base); sombra(pivo);

    const ease = (x) => 1 - Math.pow(1 - Math.min(Math.max(x, 0), 1), 3);
    root.userData.tick = (t) => {
        const abre = estatico ? 1 : ease((t - 0.3) / 1.1);
        const sobe = estatico ? 1 : ease((t - 0.9) / 1.3);
        pivo.rotation.x = -abre * 1.92;
        fones.forEach((f, i) => {
            const s = i ? 1 : -1;
            const flut = estatico ? 0 : Math.sin(t * 1.6 + i * 1.3) * 0.05 * sobe;
            f.position.y = -0.55 + sobe * 1.25 + flut;
            f.position.x = s * (0.32 + sobe * 0.18);
            f.rotation.z = s * sobe * 0.22;
            f.rotation.y = s * sobe * 0.5;
        });
    };
    root.userData.tick(estatico ? 99 : 0);
    root.position.y = 0.05;
    return root;
}

function modelo(fone, opts) {
    const m = materiais(fone?.cor || '#1a1a1e');
    return fone?.tipo === 'ouvido' ? foneOuvido(m, opts) : foneCabeca(m, opts);
}

// ==================== Estúdio ====================
function estudio(renderer) {
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.05;
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;

    const scene = new THREE.Scene();
    const pmrem = new THREE.PMREMGenerator(renderer);
    scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    pmrem.dispose();

    const key = new THREE.DirectionalLight(0xfff6e0, 2.3);
    key.position.set(2.5, 4, 3);
    key.castShadow = true;
    key.shadow.mapSize.set(1024, 1024);
    key.shadow.camera.near = 0.5;
    key.shadow.camera.far = 15;
    key.shadow.radius = 6;
    scene.add(key);
    const rim = new THREE.PointLight(RED, 14, 12);
    rim.position.set(-2.5, 1.2, -2.5);
    scene.add(rim);
    const rim2 = new THREE.PointLight(0xffffff, 5, 10);
    rim2.position.set(2.8, -0.4, -2);
    scene.add(rim2);
    scene.add(new THREE.AmbientLight(0xffffff, 0.15));

    const chao = new THREE.Mesh(new THREE.PlaneGeometry(8, 8), new THREE.ShadowMaterial({ opacity: 0.5 }));
    chao.rotation.x = -Math.PI / 2;
    chao.position.y = -1.18;
    chao.receiveShadow = true;
    scene.add(chao);

    const camera = new THREE.PerspectiveCamera(32, 1, 0.1, 50);
    camera.position.set(0, 0.55, 5.6);
    camera.lookAt(0, -0.1, 0);
    return { scene, camera };
}

// ==================== Modelo 3D real (.glb enviado no painel) ====================
const loader = new GLTFLoader();
const cacheGlb = new Map();
function carregarGlb(url) {
    if (!cacheGlb.has(url)) cacheGlb.set(url, loader.loadAsync(url));
    return cacheGlb.get(url);
}

/** Centraliza o modelo, ajusta a escala e apoia no chão do estúdio. */
function encaixar(cena) {
    const caixa = new THREE.Box3().setFromObject(cena);
    const tam = caixa.getSize(new THREE.Vector3());
    const escala = 2.3 / Math.max(tam.x, tam.y, tam.z || 1e-6);
    cena.scale.setScalar(escala);
    caixa.setFromObject(cena);
    const centro = caixa.getCenter(new THREE.Vector3());
    cena.position.x -= centro.x;
    cena.position.z -= centro.z;
    cena.position.y -= caixa.min.y + 1.1;
    cena.traverse((o) => {
        if (o.isMesh) {
            o.castShadow = true;
            o.receiveShadow = true;
            [].concat(o.material).forEach((mat) => { if ('envMapIntensity' in mat) mat.envMapIntensity = 1.1; });
        }
    });
}

/** Modelo do fone: o .glb real, se houver; senão o desenhado por código. */
async function modeloFinal(fone, opts) {
    if (fone?.modelo3d_url) {
        try {
            const gltf = await carregarGlb(fone.modelo3d_url);
            const cena = gltf.scene.clone(true);
            encaixar(cena);
            const root = new THREE.Group();
            root.add(cena);
            let mixer = null;
            if (gltf.animations?.length && !opts?.estatico) {
                mixer = new THREE.AnimationMixer(cena);
                gltf.animations.forEach((clip) => mixer.clipAction(clip).play());
            }
            let ultimo = 0;
            root.userData.tick = (t) => { mixer?.update(Math.max(0, t - ultimo)); ultimo = t; };
            root.userData.real = true;
            return root;
        } catch (err) {
            console.warn('Modelo 3D não carregou, usando o desenhado', err);
        }
    }
    return modelo(fone, opts);
}

function suportaWebGL() {
    try {
        const c = document.createElement('canvas');
        return Boolean(window.WebGLRenderingContext && (c.getContext('webgl2') || c.getContext('webgl')));
    } catch { return false; }
}

function descartar(scene) {
    scene.traverse((o) => {
        if (o.geometry) o.geometry.dispose();
        if (o.material) [].concat(o.material).forEach((mat) => mat.dispose());
    });
}

// ==================== Palco interativo ====================
/**
 * Monta o fone 3D dentro de `container`.
 * full = tela cheia: gira em todas as direções e tem zoom (pinça ou rodinha).
 */
export function mount(container, fone, { full = false } = {}) {
    if (!suportaWebGL()) return null;
    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'high-performance' });
    renderer.setPixelRatio(Math.min(devicePixelRatio || 1, 2));
    const { scene, camera } = estudio(renderer);
    // o de cabeça é mais alto, então a câmera fica mais longe
    const dist = fone?.modelo3d_url ? 5.2 : fone?.tipo === 'ouvido' ? 4.6 : 5.4;
    camera.position.set(0, 0.5, full ? dist + 0.6 : dist);

    const canvas = renderer.domElement;
    canvas.className = 'fone3d-canvas';
    container.appendChild(canvas);
    container.classList.add('loading');

    const controls = new OrbitControls(camera, canvas);
    controls.target.set(0, -0.1, 0);
    controls.enablePan = false;
    controls.enableDamping = true;
    controls.dampingFactor = 0.08;
    controls.rotateSpeed = 0.9;
    controls.autoRotate = true;
    controls.autoRotateSpeed = full ? 1.2 : fone?.tipo === 'ouvido' ? 1.6 : 2.4;
    if (full) {
        controls.enableZoom = true;
        controls.minDistance = 2.4;
        controls.maxDistance = 9;
        controls.minPolarAngle = 0.15;
        controls.maxPolarAngle = 1.75;
        canvas.style.touchAction = 'none';
    } else {
        controls.enableZoom = false;
        controls.minPolarAngle = 1.05;
        controls.maxPolarAngle = 1.62;
        canvas.style.touchAction = 'pan-y'; // rolar a página na vertical continua funcionando
    }
    let retomar;
    controls.addEventListener('start', () => { controls.autoRotate = false; clearTimeout(retomar); container.classList.add('touched'); });
    controls.addEventListener('end', () => { retomar = setTimeout(() => { controls.autoRotate = true; }, full ? 4000 : 2500); });

    let mexeu = false;
    controls.addEventListener('start', () => { mexeu = true; });
    const resize = () => {
        const w = container.clientWidth || 300;
        const h = container.clientHeight || 300;
        renderer.setSize(w, h, false);
        camera.aspect = w / h;
        camera.updateProjectionMatrix();
        // tela estreita (celular em pé): afasta a câmera para o fone caber inteiro na largura
        if (full && !mexeu) {
            const d = (dist + 0.6) * Math.max(1, 0.95 / camera.aspect);
            camera.position.setLength(d);
            controls.maxDistance = Math.max(9, d * 1.4);
        }
    };
    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(container);

    let visivel = true;
    const io = new IntersectionObserver(([e]) => { visivel = e.isIntersecting; });
    io.observe(container);

    let obj = null;
    let t0 = 0;
    let vivo = true;
    modeloFinal(fone).then((o) => {
        if (!vivo) return;
        obj = o;
        scene.add(obj);
        t0 = performance.now();
        container.classList.remove('loading');
        container.classList.add('ready');
        if (obj.userData.real) container.classList.add('real');
    });

    let raf;
    const loop = (now) => {
        raf = requestAnimationFrame(loop);
        if (!visivel || document.hidden || !obj) return;
        const t = (now - t0) / 1000;
        // entrada: cresce girando
        const intro = 1 - Math.pow(1 - Math.min(t / 1.1, 1), 3);
        obj.scale.setScalar(0.55 + 0.45 * intro);
        obj.rotation.y = (1 - intro) * -1.4;
        obj.position.y = full ? 0 : Math.sin(t * 1.3) * 0.05;
        obj.userData.tick(t);
        controls.update();
        renderer.render(scene, camera);
    };
    raf = requestAnimationFrame(loop);

    return {
        dispose() {
            vivo = false;
            cancelAnimationFrame(raf);
            clearTimeout(retomar);
            ro.disconnect();
            io.disconnect();
            controls.dispose();
            descartar(scene);
            scene.environment?.dispose();
            renderer.dispose();
            renderer.forceContextLoss();
            canvas.remove();
        },
    };
}

// ==================== Fotos 3D para os cards ====================
const cacheFotos = new Map();
const chaveFoto = (f) => f.modelo3d_url || `${f.tipo}|${f.cor}`;

export async function snapshots(fones, px = 240) {
    const out = {};
    const faltam = fones.filter((f) => {
        if (cacheFotos.has(chaveFoto(f))) { out[f.id] = cacheFotos.get(chaveFoto(f)); return false; }
        return true;
    });
    if (!faltam.length || !suportaWebGL()) return out;

    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
    renderer.setPixelRatio(1);
    renderer.setSize(px, px, false);
    const { scene, camera } = estudio(renderer);
    camera.position.set(2.1, 0.9, 5.1);
    camera.lookAt(0, -0.15, 0);
    for (const f of faltam) {
        const k = chaveFoto(f);
        if (!cacheFotos.has(k)) {
            const obj = await modeloFinal(f, { estatico: true });
            obj.rotation.y = obj.userData.real ? -0.6 : f.tipo === 'ouvido' ? -0.35 : -0.55;
            scene.add(obj);
            renderer.render(scene, camera);
            cacheFotos.set(k, renderer.domElement.toDataURL('image/png'));
            scene.remove(obj);
            if (!obj.userData.real) descartar(obj); // o .glb fica em cache para o palco
        }
        out[f.id] = cacheFotos.get(k);
    }
    scene.environment?.dispose();
    renderer.dispose();
    renderer.forceContextLoss();
    return out;
}
