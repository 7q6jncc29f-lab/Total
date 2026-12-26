const scope=self.registration.scope;
const namespace='total-shell-'+new URL(scope).pathname+'-';
const cacheName=namespace+'2.30-d2039dcbc649';
const appURL=new URL('./index.html',scope).href;
const assets=['index.html','manifest.webmanifest','icon.png','total-32.png','total-180.png','total-192.png'].map(p=>new URL(p,scope).href);
self.addEventListener('install',event=>{
 event.waitUntil((async()=>{
  const cache=await caches.open(cacheName);
  await cache.addAll(assets.map(url=>new Request(url,{cache:'reload',redirect:'error',credentials:'omit'})));
  await self.skipWaiting();
 })());
});
// Only remove known Total files in this registration's scope. An old tab
// must not evict an installing worker's cache or a sibling Pages project.
async function cleanOldFiles(){
 for(const name of await caches.keys()){
  const legacy=/^lidl-store-2\.(?:5$|[6-9]-|1[0-9]-|2[0-7]-)/.test(name);
  if(name===cacheName||!legacy)continue;
  const previous=await caches.open(name), requests=await previous.keys();
  const ours=requests.filter(req=>assets.includes(req.url));
  if(!ours.length)continue;
  if(ours.length===requests.length)await caches.delete(name);
  else for(const req of ours)await previous.delete(req);
 }
}
self.addEventListener('activate',event=>{
 event.waitUntil((async()=>{
  await cleanOldFiles();
  for(const name of await caches.keys()){
   if(name.startsWith(namespace)&&name!==cacheName)await caches.delete(name);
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
 event.waitUntil(self.registration.showNotification(data.title||'Total reminder',{
  body:data.body||'Open Total to check your shift.',icon:new URL('icon.png',scope).href,
  tag:data.tag||'lidl-reminder',data:{route}
 }));
});
self.addEventListener('notificationclick',event=>{
 event.notification.close();
 event.waitUntil((async()=>{
  const {route='#menu',week}=event.notification.data||{};
  const dest=scope+route+(route==='#rota'&&/^\d{4}-\d\d-\d\d$/.test(week)?'?week='+week:'');
  for(const windowClient of await clients.matchAll({type:'window'})){
   if(windowClient.frameType==='top-level'&&windowClient.url.startsWith(scope)){
    await windowClient.focus();windowClient.postMessage({type:'open-reminder',route,week:week||null});return;
   }
  }
  return clients.openWindow(dest);
 })());
});

// Replace the offline shell atomically. A failed fetch leaves the working copy intact.
self.addEventListener('message',event=>{
 if(!event.source?.url?.startsWith(scope)||event.data!=='refresh-total-cache'||!event.ports[0])return;
 const port=event.ports[0];
 event.waitUntil((async()=>{
  try{
   const cache=await caches.open(cacheName);
   await cache.addAll(assets.map(url=>new Request(url,{cache:'no-store',redirect:'error',credentials:'omit'})));
   await cleanOldFiles();
   for(const req of await cache.keys()){
    if(req.url.startsWith(scope)&&!assets.includes(req.url))await cache.delete(req);
   }
   port.postMessage('refreshed');
  }catch{port.postMessage('failed')}
 })());
});
