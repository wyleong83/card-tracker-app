// Versioned precache. FILES and VERSION are rewritten by tools/stamp.mjs; do not edit by hand.
/* stamp:begin */
const VERSION = 'vf8a0f6b06c';
const FILES = [
  "./",
  "icons/180.png",
  "icons/192.png",
  "icons/512.png",
  "index.html",
  "js/app.js",
  "js/db.js",
  "js/dom.js",
  "js/engine.js",
  "js/facts.js",
  "js/insights.js",
  "js/items.js",
  "js/localask.js",
  "js/ocr.js",
  "js/overview.js",
  "js/parse.js",
  "js/safe.js",
  "js/sync.js",
  "js/toast.js",
  "js/txnform.js",
  "js/ui.js",
  "js/version.js",
  "js/views/ask.js",
  "js/views/cards.js",
  "js/views/log.js",
  "js/views/now.js",
  "js/views/scan.js",
  "js/views/settings.js",
  "manifest.webmanifest",
  "style.css",
  "vendor/tesseract/LICENSE-tesseract.js-core.txt",
  "vendor/tesseract/LICENSE-tesseract.js.md",
  "vendor/tesseract/eng.traineddata.gz",
  "vendor/tesseract/tesseract-core-lstm.wasm",
  "vendor/tesseract/tesseract-core-lstm.wasm.js",
  "vendor/tesseract/tesseract-core-relaxedsimd-lstm.wasm",
  "vendor/tesseract/tesseract-core-relaxedsimd-lstm.wasm.js",
  "vendor/tesseract/tesseract-core-simd-lstm.wasm",
  "vendor/tesseract/tesseract-core-simd-lstm.wasm.js",
  "vendor/tesseract/tesseract.esm.min.js",
  "vendor/tesseract/worker.min.js"
];
/* stamp:end */
const CACHE = 'card-tracker-' + VERSION;

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    // all or nothing: if one file fails the install fails and the old version keeps running
    await Promise.all(FILES.map(async (f) => {
      const res = await fetch(new Request(new URL(f, self.registration.scope), { cache: 'reload' }));
      if (!res.ok) throw new Error('precache failed for ' + f);
      await cache.put(new URL(f, self.registration.scope), res);
    }));
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    for (const k of await caches.keys()) if (k.startsWith('card-tracker-') && k !== CACHE) await caches.delete(k);
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const hit = await cache.match(req, { ignoreSearch: true });
    if (hit) return hit;
    if (req.mode === 'navigate') {
      const index = await cache.match(new URL('index.html', self.registration.scope));
      if (index) return index;
    }
    return fetch(req);
  })());
});

self.addEventListener('message', async (event) => {
  const msg = event.data || {};
  if (msg.type === 'SKIP_WAITING') self.skipWaiting();
  if (msg.type === 'STATUS' && event.source) {
    const cache = await caches.open(CACHE);
    const keys = await cache.keys();
    event.source.postMessage({ type: 'STATUS', version: VERSION, ready: keys.length >= FILES.length && FILES.length > 0, count: keys.length, expected: FILES.length });
  }
});
