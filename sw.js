const scope=self.registration.scope;
const namespace='total-shell-'+new URL(scope).pathname+'-';
const cacheName=namespace+'2.36-18b0d3affe01';
const appURL=new URL('./index.html',scope).href;
const files={"index.html":"sha256-GLDTr/4BYAnZCB4Gox+/popObKnoeCZhfL2dnNLTidY=","manifest.webmanifest":"sha256-OPeA5EmQwlFeRIZZ1kpZpRuWqcKrWrlcjvf8AFKSI88=","icon.png":"sha256-kodIhT1JeZaIvdQfSJFJqCW6IOWOntJB7WAb5Unx/D0=","total-32.png":"sha256-wG/TpxagqH9HxlICquEE9IUdRWl2BIw36VWFMkeGQ7o=","total-180.png":"sha256-BjABsF4uV6bGoXRt/K+urqzWzDsf+Migg6nBIlbEgOk=","total-192.png":"sha256-EQeqdVX9k1g25eY2OvnTSGle9w/s077ziD3KEJQH4xY="};
const assets=Object.keys(files).map(p=>new URL(p,scope).href);
async function refreshShell(cache){
 // A successful HTTP response can contain a maintenance page or a file
 // from a different release. Integrity failures reject the entire batch.
 const requests=Object.entries(files).map(([name,integrity])=>new Request(new URL(name,scope),{
  cache:'no-store',redirect:'error',credentials:'omit',integrity
 }));
 await cache.addAll(requests);
}
self.addEventListener('install',event=>{
 event.waitUntil((async()=>{
  const cache=await caches.open(cacheName);
  await refreshShell(cache);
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
 if(event.data!=='check-cache'&&event.data!=='check-total')return;
 event.waitUntil((async()=>{
  let ready=false;
  try{
   const cache=await caches.open(cacheName);
   const matches=await Promise.all(assets.map(url=>cache.match(url)));
   ready=matches.every(response=>response?.ok);
  }catch{}
  event.ports[0]?.postMessage(event.data==='check-total'?{ready,release:'2.36'}:
    ready?'offline-ready':'offline-incomplete');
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
// Receipts are device-local, limited to the most recent 30 processed pushes.
// A provider accepting a send request cannot create a successful receipt.
function recordPush(entry){
 return new Promise((resolve,reject)=>{
  const req=indexedDB.open('total-push-v1',1);
  req.onupgradeneeded=()=>req.result.createObjectStore('log');
  req.onerror=()=>reject(req.error);
  req.onsuccess=()=>{
   const db=req.result,tx=db.transaction('log','readwrite'),store=tx.objectStore('log'),old=store.get('recent');
   old.onsuccess=()=>store.put([entry,...(old.result||[])].slice(0,30),'recent');
   tx.oncomplete=()=>{db.close();resolve()};
   tx.onabort=()=>{db.close();reject(tx.error)};
  };
 });
}
self.addEventListener('push',event=>{
 let data={};try{data=event.data.json()||{}}catch{}
 let route='';try{route=new URL(data.url,scope).hash}catch{}
 if(!/^#(menu|notifications|rota|tool-[013]|training|tasks|handover|external-(6|7|8|9|10))$/.test(route))route='#menu';
 event.waitUntil((async()=>{
  const test=data.tag==='lidl-test';
  const title=test?'Total push test':'Total reminder';
  await self.registration.showNotification(title,{
   body:test?'Open Total to review this test.':'Open Total to review your reminder.',
   icon:new URL('icon.png',scope).href,tag:data.tag||'lidl-reminder',data:{route}
  });
  if(!event.isTrusted)return;
  const receipt=test&&typeof data.receipt==='string'&&/^[a-f0-9-]{36}$/.test(data.receipt)?data.receipt:null;
  const entry={title:typeof data.title==='string'?data.title.slice(0,100):title,time:Date.now(),receipt};
  await recordPush(entry).catch(()=>{});
  for(const client of await clients.matchAll({type:'window'})){
   if(client.url.startsWith(scope))client.postMessage({type:'total-push-received'});
  }
 })());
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
   await refreshShell(cache);
   await cleanOldFiles();
   for(const req of await cache.keys()){
    if(req.url.startsWith(scope)&&!assets.includes(req.url))await cache.delete(req);
   }
   port.postMessage('refreshed');
  }catch{port.postMessage('failed')}
 })());
});
