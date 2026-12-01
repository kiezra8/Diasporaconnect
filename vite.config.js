import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// The published page carries the same browser security policy as public/_headers
const pagePolicy = {
  name: 'page-policy',
  apply: 'build',
  transformIndexHtml() {
    const policy = readFileSync(new URL('./public/_headers', import.meta.url), 'utf8')
      .match(/Content-Security-Policy: (.*)/)[1].trim().replace(/frame-ancestors [^;]*; ?/, '');
    return [{ tag: 'meta', attrs: { 'http-equiv': 'Content-Security-Policy', content: policy }, injectTo: 'head-prepend' }];
  }
};

// Keeps the app itself on the device so it opens without internet. Records are never kept here
// (the data layer does that); Supabase and other sites are always left alone.
const serviceWorker = {
  name: 'service-worker',
  apply: 'build',
  generateBundle(_options, bundle) {
    const files = Object.keys(bundle).filter((f) => /\.(js|css)$/.test(f)).map((f) => `/${f}`);
    const list = ['/index.html', '/images/logo.jpg', '/favicon.ico', ...files];
    const version = createHash('sha256').update(list.join('|') + Date.now()).digest('hex').slice(0, 12);
    this.emitFile({
      type: 'asset',
      fileName: 'sw.js',
      source: `const CACHE='dc-app-${version}';const FILES=${JSON.stringify(list)};
self.addEventListener('install',e=>e.waitUntil(caches.open(CACHE).then(c=>Promise.all(FILES.map(f=>fetch(f==='/index.html'?'/':f,{cache:'reload'}).then(r=>ok(f,r)?c.put(f,r):undefined).catch(()=>{}))))));
self.addEventListener('activate',e=>e.waitUntil(caches.keys().then(k=>Promise.all(k.filter(n=>n.startsWith('dc-app-')&&n!==CACHE).map(n=>caches.delete(n)))).then(()=>self.clients.claim())));
function ok(path,r){return r&&r.ok&&!r.redirected&&(path==='/index.html'||!/text\\/html/.test(r.headers.get('content-type')||''))}
self.addEventListener('fetch',e=>{const q=e.request,u=new URL(q.url);
if(q.method!=='GET'||u.origin!==location.origin||q.headers.has('range')||/\\.(mp4|webm)$/.test(u.pathname)||u.pathname==='/sw.js')return;
if(q.mode==='navigate'){e.respondWith(page(q));return}
if(/^\\/(assets|images)\\//.test(u.pathname)||u.pathname==='/favicon.ico')e.respondWith(file(q,u.pathname))});
self.addEventListener('notificationclick',e=>{e.notification.close();const url=(e.notification.data&&e.notification.data.url)||'/';const id=new URL(url,location.origin).searchParams.get('chat')||'';
e.waitUntil(self.clients.matchAll({type:'window',includeUncontrolled:true}).then(list=>{const c=list.find(w=>new URL(w.url).origin===location.origin);if(c){c.postMessage({type:'dc-open-chat',memberId:id});return c.focus()}return self.clients.openWindow(url)}))});
async function page(q){try{const r=await Promise.race([fetch(q),new Promise((_,n)=>setTimeout(()=>n(new Error('slow')),6000))]);if(r.ok&&/text\\/html/.test(r.headers.get('content-type')||'')&&!r.redirected){const c=await caches.open(CACHE);c.put('/index.html',r.clone())}return r}catch(err){const hit=await caches.match('/index.html');return hit||fetch(q)}}
async function file(q,path){const hit=await caches.match(path);if(hit)return hit;const r=await fetch(q);if(ok(path,r)&&r.status===200&&Number(r.headers.get('content-length')||0)<1500000){const c=await caches.open(CACHE);c.put(path,r.clone()).catch(()=>{})}return r}
`
    });
  }
};

export default defineConfig({
  plugins: [react(), pagePolicy, serviceWorker],
  server: {
    port: 3000,
    open: false,
    host: true
  },
  optimizeDeps: {
    include: ['react', 'react-dom', 'react-router-dom', 'lucide-react', 'recharts', 'clsx', 'tailwind-merge']
  }
});
