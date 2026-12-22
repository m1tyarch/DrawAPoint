// Offline: every file the page needs is kept, and the network is still asked
// first, so an online visit always gets the latest version.

const CACHE = 'drawapoint';

const SHELL = [
  './',
  'index.html',
  'style.css',
  'favicon.svg',
  'manifest.webmanifest',
  'fonts/sue-ellen-francisco-latin.woff2',
  'icons/icon-192.png',
  'icons/icon-512.png',
  'icons/maskable-192.png',
  'icons/maskable-512.png',
  'icons/apple-touch-icon.png',
  'src/drawing.js',
  'src/history.js',
  'src/icons.js',
  'src/ink.js',
  'src/keys.js',
  'src/legacy.js',
  'src/main.js',
  'src/motion.js',
  'src/pigments.js',
  'src/render.js',
  'src/room.js',
  'src/scene.js',
  'src/shapes.js',
  'src/store.js',
  'src/view.js',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(self.clients.claim());
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== location.origin) return;
  e.respondWith(
    fetch(req)
      .then((res) => {
        if (res.ok) {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(req, copy));
        }
        return res;
      })
      .catch(async () => (await caches.match(req, { ignoreSearch: true }))
        || (req.mode === 'navigate' && (await caches.match('index.html')))
        || Response.error()),
  );
});
