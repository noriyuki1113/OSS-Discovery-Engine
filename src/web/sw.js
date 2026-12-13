// Service worker. Caches ONLY the static shell (no data): API responses are private and never cached or stored.
// VERSION is replaced at build time with a hash of the shell, so every deploy installs a new worker. A new worker
// activates immediately (skipWaiting) and the page reloads onto it; only the static shell is cached, never data.
const VERSION = '__BUILD__';
const CACHE = `atlas-shell-${VERSION}`;
const SHELL = ['/', '/app.js', '/styles.css', '/manifest.webmanifest', '/icon.svg', '/offline.html', '/icons/icon-192.png', '/icons/apple-touch-icon.png'];

self.addEventListener('install', (e) => {
  // Same-origin redirects are followed (Workers Static Assets serves /offline.html at /offline). A redirect to another
  // origin - an expired Cloudflare Access session sending us to the login page - is never cached as the app.
  e.waitUntil(caches.open(CACHE).then((c) => Promise.all(SHELL.map((u) => fetch(u, { cache: 'no-cache' }).then((r) => {
    if (!r.ok || new URL(r.url).origin !== location.origin) throw new Error(`${u}: ${r.status} ${r.url}`);
    // a redirected response cannot answer a navigation: store a plain copy
    return c.put(u, r.redirected ? new Response(r.body, { status: r.status, statusText: r.statusText, headers: r.headers }) : r);
  })))).then(() => self.skipWaiting()));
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
