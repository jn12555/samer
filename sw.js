// Samer service worker: keeps the app, its document readers, the QR library and the fonts
// on the device after the first online visit, so Samer opens and works fully offline.
const CACHE = 'samer-1.0';   // raise with every release that changes vendor/ or fonts/
const FONTS = ['inter-latin-wght', 'inter-latin-ext-wght', 'source-serif-4-latin-wght', 'source-serif-4-latin-ext-wght',
  'tajawal-arabic-500', 'tajawal-latin-500', 'tajawal-arabic-800', 'tajawal-latin-800',
  'noto-naskh-arabic-arabic-500', 'noto-naskh-arabic-latin-500', 'noto-naskh-arabic-arabic-700', 'noto-naskh-arabic-latin-700'];
const APP = [
  './', './index.html', './manifest.webmanifest',
  './icons/icon-192.png', './icons/icon-512.png', './icons/icon-maskable-512.png',
  './icons/apple-touch-icon.png', './icons/samer-logo.svg',
  './vendor/mammoth.browser.min.js', './vendor/pdf.min.js', './vendor/pdf.worker.min.js', './vendor/qrcode.js',
  ...FONTS.map((f) => './fonts/' + f + '-normal.woff2')
];

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    await cache.addAll(APP);
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) if (key !== CACHE) await caches.delete(key);
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  // the app itself: network first so updates arrive immediately. If the network fails, or takes
  // longer than 3 seconds (venue Wi-Fi that is connected but dead), the saved copy opens instead.
  if (url.origin === self.location.origin) {
    if (/\/(vendor|fonts)\//.test(url.pathname)) {   // these only change with a release: saved copy first
      event.respondWith(caches.match(req).then((hit) => hit || fetch(req)));
      return;
    }
    const network = fetch(req).then(async (res) => {
      if (res.ok) await (await caches.open(CACHE)).put(req, res.clone());
      return res;
    });
    event.waitUntil(network.catch(() => {}));
    event.respondWith((async () => {
      const cache = await caches.open(CACHE);
      const saved = (await cache.match(req, { ignoreSearch: true })) ||
                    (req.mode === 'navigate' ? await cache.match('./index.html') : undefined);
      if (!saved) return network;
      const late = new Promise((resolve) => setTimeout(() => resolve(saved), 3000));
      return Promise.race([network.catch(() => saved), late]);
    })());
    return;
  }
});
