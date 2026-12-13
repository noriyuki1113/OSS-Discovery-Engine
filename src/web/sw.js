// Service worker. Caches ONLY the static shell (no data): API responses are private and never cached or stored.
// VERSION is replaced at build time with a hash of the shell, so every deploy installs a new worker; the page
// shows an "update available" banner and activates it on request (no surprise reloads mid-task).
const VERSION = '__BUILD__';
const CACHE = `atlas-shell-${VERSION}`;
const SHELL = ['/', '/app.js', '/styles.css', '/manifest.webmanifest', '/icon.svg', '/offline.html', '/icons/icon-192.png', '/icons/apple-touch-icon.png'];

// The first service worker ('atlas-shell-v1') served app.js cache-first and its pages have no "update" banner, so a
// new worker waiting behind it would never be activated: take over immediately when that legacy cache exists.
const LEGACY_CACHES = ['atlas-shell-v1'];

self.addEventListener('install', (e) => {
  // `redirect: 'error'` so an expired Cloudflare Access session (redirect to the login page) is never cached as the app
  e.waitUntil(caches.open(CACHE).then((c) => Promise.all(SHELL.map((u) => fetch(u, { redirect: 'error', cache: 'no-cache' }).then((r) => {
    if (!r.ok) throw new Error(`${u}: ${r.status}`);
    return c.put(u, r);
  })))).then(async () => {
    for (const k of LEGACY_CACHES) if (await caches.has(k)) return self.skipWaiting();
  }));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k.startsWith('atlas-shell-') && k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('message', (e) => {
  if (e.data === 'skip-waiting') self.skipWaiting();
  if (e.data === 'version' && e.source) e.source.postMessage({ type: 'version', version: VERSION });
});
self.addEventListener('fetch', (e) => {
  const req = e.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== location.origin || url.pathname.startsWith('/api/')) return; // network only
  if (req.mode === 'navigate') {
    // network first (keeps Access login redirects working); offline -> cached app shell, else the offline page
    e.respondWith(fetch(req).catch(async () => (await caches.match('/')) || (await caches.match('/offline.html')) || Response.error()));
    return;
  }
  if (!SHELL.includes(url.pathname)) return;
  // shell assets: cache first, refreshed by the next deploy's install
  e.respondWith(caches.match(url.pathname).then((r) => r || fetch(req)));
});

// ---- Web Push: the owner's morning summary / test notifications. iOS requires a visible notification for every push.
const safePath = (u) => (typeof u === 'string' && u.startsWith('/') && !u.startsWith('//') ? u : '/dashboard');
self.addEventListener('push', (e) => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch { d = {}; }
  const title = typeof d.title === 'string' ? d.title.slice(0, 80) : 'ATLAS';
  const body = typeof d.body === 'string' ? d.body.slice(0, 300) : '';
  const jobs = [self.registration.showNotification(title, { body, icon: '/icons/icon-192.png', badge: '/icons/icon-192.png', tag: typeof d.tag === 'string' ? d.tag : 'atlas', data: { url: safePath(d.url) } })];
  const nav = self.navigator;
  if (typeof d.badge === 'number' && nav && nav.setAppBadge) jobs.push((d.badge > 0 ? nav.setAppBadge(d.badge) : nav.clearAppBadge()).catch(() => {}));
  e.waitUntil(Promise.all(jobs));
});
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const url = safePath(e.notification.data && e.notification.data.url);
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
    const w = list.find((c) => new URL(c.url).origin === location.origin);
    if (w) return w.navigate(url).then((c) => (c || w).focus()).catch(() => w.focus());
    return self.clients.openWindow(url);
  }));
});
