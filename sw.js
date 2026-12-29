// Keeps the whole app on the phone, so it opens with no signal. A new version is fetched whole in the background, then takes over; the page reloads itself when that can't interrupt anything.
const CACHE = 'hulk-f01e89217ef5', FILES = ["./","app.js","engine.js","github.js","icon-180.png","icon-192.png","icon-512.png","index.html","manifest.webmanifest","style.css"];
self.addEventListener('install', e => e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES.map(f => new Request(f, { cache: 'reload' })))).then(() => self.skipWaiting())));
self.addEventListener('activate', e => e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k.startsWith('hulk-') && k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())));
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url); if (e.request.method !== 'GET' || u.origin !== location.origin) return;
  e.respondWith(caches.open(CACHE).then(async c => (await c.match(e.request.mode === 'navigate' ? './' : e.request, { ignoreSearch: true })) ?? fetch(e.request)));
});
