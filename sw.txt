const cacheName = 'lidl-store-2.1';
self.addEventListener('install', e => e.waitUntil(caches.open(cacheName).then(c => c.addAll(['./', './index.html', './manifest.webmanifest', './icon.png'])).then(() => self.skipWaiting())));
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET' || !e.request.url.startsWith(self.registration.scope)) return;
  e.respondWith(fetch(e.request).catch(async () => {
    const c = await caches.open(cacheName);
    return await c.match(e.request, {ignoreSearch:true}) || Response.error();
  }));
});
