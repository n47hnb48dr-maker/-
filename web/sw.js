// Davylen service worker: offline app shell, network-first API, web push.
const VERSION = 'davylen-shell-v2';
const SHELL = ['/', '/index.html', '/css/style.css', '/css/app.css', '/shared/texts.js', '/manifest.webmanifest',
  '/icons/icon.svg', '/icons/icon-192.png', '/vendor/leaflet/leaflet.css', '/vendor/leaflet/leaflet.js',
  '/vendor/markercluster/MarkerCluster.css', '/vendor/markercluster/MarkerCluster.Default.css', '/vendor/markercluster/leaflet.markercluster.js'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== location.origin) return;
  // API, documents and live events are never cached: they are private and must be fresh.
  if (url.pathname.startsWith('/api/')) return;
  // The staff panel is never cached or served offline.
  if (url.pathname.startsWith('/admin') || url.pathname === '/js/admin.js') return;
  // App code and styles: network first, cache as fallback (offline).
  e.respondWith(fetch(req).then((res) => {
    if (res.ok && (res.type === 'basic')) { const copy = res.clone(); caches.open(VERSION).then((c) => c.put(req, copy)); }
    return res;
  }).catch(() => caches.match(req).then((m) => m || (req.mode === 'navigate' ? caches.match('/index.html') : Response.error()))));
});

self.addEventListener('push', (e) => {
  let data = {};
  try { data = e.data ? e.data.json() : {}; } catch { data = { body: e.data && e.data.text() }; }
  e.waitUntil(self.registration.showNotification(data.title || 'Davylen', {
    body: data.body || '', icon: '/icons/icon-192.png', badge: '/icons/icon-192.png', data: { url: data.url || '/' }, tag: data.tag,
  }));
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const target = new URL(e.notification.data?.url || '/', location.origin).href;
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
    for (const c of list) if (c.url.startsWith(location.origin)) { c.navigate(target); return c.focus(); }
    return self.clients.openWindow(target);
  }));
});
