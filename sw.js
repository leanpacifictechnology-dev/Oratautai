/* Ora Tautai service worker: app works offline after first visit. */
const VERSION = 'ot-v1.0.14';
const SHELL = ['./', 'index.html', 'css/app.css', 'js/core.js', 'js/spots.js', 'js/app.js', 'vendor/leaflet.js', 'vendor/leaflet.css',
  'vendor/suncalc.js', 'js/config.js', 'js/account.js', 'icons/logo-stacked.png', 'manifest.webmanifest', 'icons/icon-192.png', 'icons/icon-512.png', 'icons/badge.png'];
const TILES = 'if-tiles';

self.addEventListener('install', e => {
  e.waitUntil(caches.open(VERSION).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== VERSION && k !== TILES).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET') return;
  // Map tiles: keep the ones you have viewed, so the coast still shows offshore.
  if (url.hostname === 'tile.openstreetmap.org') {
    e.respondWith(caches.open(TILES).then(async c => {
      const hit = await c.match(e.request);
      if (hit) return hit;
      try { const r = await fetch(e.request); if (r.ok) c.put(e.request, r.clone()); return r; }
      catch (err) { return new Response('', { status: 504 }); }
    }));
    return;
  }
  // App files: network first (so updates arrive), fall back to cache offline.
  if (url.origin === self.location.origin) {
    e.respondWith(fetch(e.request, { cache: 'no-cache' }).then(r => {
      if (r.ok) { const cp = r.clone(); caches.open(VERSION).then(c => c.put(e.request, cp)); }
      return r;
    }).catch(() => caches.match(e.request).then(r => r || caches.match('index.html'))));
  }
  // Weather APIs are handled by the app (it saves the last data itself).
});
