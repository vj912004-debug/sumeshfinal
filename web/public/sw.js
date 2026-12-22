// Keeps the app and the lists a field engineer needs available without network. Cleared at sign-out.
const SHELL = 'shell-v1', DATA = 'data-v1'
const KEEP = /^\/api\/(me|lookup\/|docs\/(engineer_schedule|service_ticket|visit_report|service_report|site_visit_report)|doc\/)/
self.addEventListener('install', e => e.waitUntil(caches.open(SHELL).then(c => c.addAll(['/', '/icon.svg', '/manifest.webmanifest'])).then(() => self.skipWaiting())))
self.addEventListener('activate', e => e.waitUntil(caches.keys().then(k => Promise.all(k.filter(x => x !== SHELL && x !== DATA).map(x => caches.delete(x)))).then(() => self.clients.claim())))
self.addEventListener('message', e => { if (e.data === 'signout') e.waitUntil(caches.delete(DATA)) })
self.addEventListener('fetch', e => {
  const q = e.request, u = new URL(q.url)
  if (q.method !== 'GET' || u.origin !== location.origin) return
  if (u.pathname.startsWith('/api/')) {
    if (!KEEP.test(u.pathname) || /\/(print|history)/.test(u.pathname)) return
    const key = u.pathname + u.search + '#' + (q.headers.get('x-company') || '')
    e.respondWith(fetch(q).then(r => { if (r.ok) { const c = r.clone(); caches.open(DATA).then(d => d.put(new Request(u.origin + '/_c/' + encodeURIComponent(key)), c)) } return r }).catch(async err => (await (await caches.open(DATA)).match(u.origin + '/_c/' + encodeURIComponent(key))) || Promise.reject(err)))
    return
  }
  if (q.mode === 'navigate') { e.respondWith(fetch(q).then(r => { if (r.ok) { const c = r.clone(); caches.open(SHELL).then(s => s.put('/', c)) } return r }).catch(() => caches.match('/'))); return }
  if (u.pathname.startsWith('/assets/')) e.respondWith(caches.match(q).then(h => h || fetch(q).then(r => { if (r.ok) { const c = r.clone(); caches.open(SHELL).then(s => s.put(q, c)) } return r })))
})
