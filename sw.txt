const cacheName = 'lidl-store-2.5';
self.addEventListener('install', e => e.waitUntil(caches.open(cacheName).then(c => c.addAll(['./', './index.html', './manifest.webmanifest', './icon.png'])).then(() => self.skipWaiting())));
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET' || !e.request.url.startsWith(self.registration.scope)) return;
  e.respondWith(fetch(e.request).catch(async () => {
    const c = await caches.open(cacheName);
    return await c.match(e.request, {ignoreSearch:true}) || Response.error();
  }));
});

self.addEventListener('push',event=>{
 event.waitUntil((async()=>{
 let data={};try{data=event.data.json()}catch{}
 const allowed=['tool-0','tool-1','tool-3','training','tasks','handover','plu','external-6','external-7','external-8','external-9','external-10'].map(route=>'https://7q6jncc29f-lab.github.io/Total/#'+route);
 await self.registration.showNotification(data.title||'Lidl reminder',{body:data.body||'Open Lidl to check your tasks.',icon:'./icon.png',tag:data.tag||'lidl-reminder',data:{url:allowed.includes(data.url)?data.url:new URL('./',self.registration.scope).href}});
 })());
});
self.addEventListener('notificationclick',event=>{
 event.notification.close();
 event.waitUntil((async()=>{
 const url=event.notification.data.url;
 const windows=await clients.matchAll({type:'window',includeUncontrolled:true});
 for(const client of windows)if(client.url.startsWith(self.registration.scope)){await client.navigate(url);return client.focus()}
 return clients.openWindow(url);
 })());
});
