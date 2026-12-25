// Keeps the app itself available offline. Weather data is never stored here.
const VERSION = '__VERSION__';
const FILES = __FILES__;
const CACHE = `the-weather-app-${VERSION}`;

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES.map((f) => new Request(f, { cache: 'reload' })))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  // The previous version stays one release longer, so a page already open can still load its files.
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k.startsWith('the-weather-app-') && k !== CACHE).slice(0, -1).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
/** This version's file first. The previous version is kept only for pages that were already open. */
const saved = async (req, opts) => (await (await caches.open(CACHE)).match(req, opts)) || caches.match(req, opts);
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin || !url.pathname.startsWith(new URL('./', location).pathname)) return;
  if (e.request.mode === 'navigate') {
    e.respondWith(fetch(e.request).catch(async () => (await saved(url.origin + url.pathname)) || (await saved(new URL('./', location).href)) || Response.error()));
    return;
  }
  e.respondWith(saved(e.request, { ignoreSearch: true }).then((hit) => hit || fetch(e.request)));
});
