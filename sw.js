const cacheName='lidl-store-2.11-4998809b1f1f';
const scope=self.registration.scope;
const appURL=new URL('./index.html',scope).href;
const assets=['index.html','manifest.webmanifest','icon.png'].map(p=>new URL(p,scope).href);
self.addEventListener('install',event=>{
 event.waitUntil((async()=>{
  const cache=await caches.open(cacheName);
  await cache.addAll(assets.map(url=>new Request(url,{cache:'reload'})));
  await self.skipWaiting();
 })());
});
self.addEventListener('activate',event=>{
 event.waitUntil((async()=>{
  for(const name of await caches.keys()){
   if(name!==cacheName&&(name==='lidl-store-2.5'||name.startsWith('lidl-store-2.6-')||name.startsWith('lidl-store-2.7-')||name.startsWith('lidl-store-2.8-')||name.startsWith('lidl-store-2.9-')||name.startsWith('lidl-store-2.10-')||name.startsWith('lidl-store-2.11-')))await caches.delete(name);
  }
  await clients.claim();
 })());
});
self.addEventListener('message',event=>{
 if(event.data!=='check-cache')return;
 event.waitUntil((async()=>{
  const cache=await caches.open(cacheName);
  if(await cache.match(appURL))event.ports[0]?.postMessage('offline-ready');
 })());
});
self.addEventListener('fetch',event=>{
 if(event.request.method!=='GET')return;
 const url=new URL(event.request.url);
 url.search='';url.hash='';
 const resource=url.href===scope?appURL:url.href;
 if(!assets.includes(resource))return;
 event.respondWith((async()=>{
  const cache=await caches.open(cacheName);
  // A new build changes the worker hash, atomically refreshing its complete offline copy.
  return await cache.match(resource)||fetch(event.request);
 })());
});
self.addEventListener('push',event=>{
 let data={};try{data=event.data.json()}catch{}
 let route='';try{route=new URL(data.url,scope).hash}catch{}
 if(!/^#(menu|rota|tool-[013]|training|tasks|handover|external-(6|7|8|9|10))$/.test(route))route='#menu';
 event.waitUntil(self.registration.showNotification(data.title||'Lidl reminder',{
  body:data.body||'Open Lidl to check your shift.',icon:new URL('icon.png',scope).href,
  tag:data.tag||'lidl-reminder',data:{route}
 }));
});
self.addEventListener('notificationclick',event=>{
 event.notification.close();
 event.waitUntil((async()=>{
  const dest=scope+(event.notification.data?.route||'#menu');
  for(const windowClient of await clients.matchAll({type:'window'})){
   if(windowClient.frameType==='top-level'&&windowClient.url.startsWith(scope)){
    await windowClient.focus();windowClient.postMessage({type:'open-reminder',route:event.notification.data?.route});return;
   }
  }
  return clients.openWindow(dest);
 })());
});
