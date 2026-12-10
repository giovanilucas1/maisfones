/* Service worker do aluguel de fones.
   - Casca (HTML/CSS/JS/ícones) em cache: abre rápido e mostra a tela mesmo sem internet.
   - A API nunca é cacheada: disponibilidade e pagamento sempre vêm do servidor. */
const VERSION = 'gympulse-v12';
const at = (p) => new URL(p, self.location).href;
const HOME = at('./');
const SHELL = [
    './', 'fones.css', 'fones.js', 'demo-api.js', 'manifest.webmanifest',
    'icons/icon-192.png', 'icons/icon-512.png', 'icons/apple-touch-icon.png', 'img/logo.png', 'img/logo.svg', 'vendor/qrcode.js', 'fone3d.js', 'vendor/three/three.module.min.js', 'vendor/three/OrbitControls.js', 'vendor/three/RoomEnvironment.js', 'vendor/three/RoundedBoxGeometry.js', 'vendor/three/GLTFLoader.js', 'vendor/three/BufferGeometryUtils.js',
].map(at);

self.addEventListener('install', (event) => {
    event.waitUntil(caches.open(VERSION).then((cache) => cache.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
    event.waitUntil(
        caches.keys()
            .then((keys) => Promise.all(keys.filter((k) => (k.startsWith('mais-fones-') || k.startsWith('gympulse-')) && k !== VERSION).map((k) => caches.delete(k))))
            .then(() => self.clients.claim()),
    );
});

self.addEventListener('fetch', (event) => {
    const req = event.request;
    if (req.method !== 'GET') return;
    const url = new URL(req.url);
    if (url.origin !== location.origin || url.pathname.includes('/api/')) return;

    if (req.mode === 'navigate') {
        event.respondWith(
            fetch(req)
                .then((res) => {
                    const copy = res.clone();
                    caches.open(VERSION).then((c) => c.put(HOME, copy));
                    return res;
                })
                .catch(() => caches.match(HOME)),
        );
        return;
    }

    // Arquivos do app: rede primeiro (sempre a versão nova); cache só sem internet
    event.respondWith(
        fetch(req)
            .then((res) => {
                if (res.ok) {
                    const copy = res.clone();
                    caches.open(VERSION).then((c) => c.put(req, copy));
                }
                return res;
            })
            .catch(() => caches.match(req)),
    );
});

// Notificações do aluguel ("faltam 10 min", "passou do horário")
self.addEventListener('push', (event) => {
    let msg = {};
    try { msg = event.data.json(); } catch { msg = { titulo: 'GymPulse', corpo: event.data?.text() || '' }; }
    event.waitUntil(self.registration.showNotification(msg.titulo || 'GymPulse', {
        body: msg.corpo || '',
        icon: at('icons/icon-192.png'),
        badge: at('icons/icon-192.png'),
        tag: msg.tag,
        renotify: true,
        vibrate: [120, 60, 120],
        data: { url: new URL(msg.url || './', self.location).href },
    }));
});
self.addEventListener('notificationclick', (event) => {
    event.notification.close();
    const url = event.notification.data?.url || HOME;
    event.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((wins) => {
        const aberto = wins.find((w) => w.url.startsWith(HOME));
        if (aberto) return aberto.navigate(url).then((w) => (w || aberto).focus());
        return self.clients.openWindow(url);
    }));
});
