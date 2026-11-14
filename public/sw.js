// Offline shell + "Share to Capture" from other apps. Never caches documents or API responses.
const CACHE = 'pc-shell-v1';
const SHELL = ['/', '/index.html', '/app.css', '/app.js', '/imaging.js', '/paperless.js', '/queue.js', '/store.js',
  '/pdf.js', '/md5.js', '/extract.js', '/icon.svg', '/manifest.webmanifest'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (url.origin !== location.origin) return;
  if (e.request.method === 'POST' && url.pathname === '/share') { e.respondWith(receiveShare(e.request)); return; }
  if (e.request.method !== 'GET' || url.pathname.startsWith('/api/') || url.pathname === '/app-config.json') return;
  // Network first so updates land; cached shell when offline.
  e.respondWith(fetch(e.request).then((res) => {
    const copy = res.clone();
    if (res.ok) caches.open(CACHE).then((c) => c.put(e.request, copy));
    return res;
  }).catch(() => caches.match(e.request).then((r) => r || caches.match('/index.html'))));
});

async function receiveShare(request) {
  const form = await request.formData();
  const files = form.getAll('files').filter((f) => typeof f !== 'string');
  const db = await new Promise((res, rej) => {
    const r = indexedDB.open('paperless-capture', 1);
    r.onupgradeneeded = () => {
      for (const s of ['queue', 'saved', 'shared', 'session']) if (!r.result.objectStoreNames.contains(s)) r.result.createObjectStore(s, { keyPath: 'id' });
    };
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
  await new Promise((res, rej) => {
    const t = db.transaction('shared', 'readwrite');
    files.forEach((file, i) => t.objectStore('shared').put({ id: `${Date.now()}-${i}`, file }));
    t.oncomplete = res; t.onerror = () => rej(t.error);
  });
  return Response.redirect('/?shared=1', 303);
}
