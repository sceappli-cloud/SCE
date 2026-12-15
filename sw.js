/*
 * SCE — service worker : garde l'application sur le téléphone pour qu'elle s'ouvre sans réseau.
 * Les données (clients, fiches…) sont gardées à part, dans la base locale du navigateur (voir app.js).
 * Changez VERSION à chaque mise en ligne d'une nouvelle version pour que les téléphones la récupèrent.
 */
const VERSION = 'sce-lot4-5';
const FICHIERS = [
  './', 'index.html', 'styles.css', 'config.js', 'app.js', 'demo.js', 'vendor/htm-preact.js',
  'manifest.webmanifest', 'img/logo-sce.png', 'img/logo-sce-dark.png', 'icons/icon-192.png', 'icons/apple-touch-icon.png',
];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(VERSION).then(c => c.addAll(FICHIERS)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(cles => Promise.all(cles.filter(k => k !== VERSION).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});

self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET') return;                       // les échanges avec le serveur ne passent jamais par le cache
  if (url.origin === location.origin) {
    // Fichiers de l'application : réseau d'abord (pour avoir la dernière version), cache si pas de réseau
    e.respondWith(fetch(e.request).then(r => { const copie = r.clone(); caches.open(VERSION).then(c => c.put(e.request, copie)); return r; })
      .catch(() => caches.match(e.request).then(r => r || caches.match('index.html'))));
  } else if (url.host === 'fonts.googleapis.com' || url.host === 'fonts.gstatic.com') {
    e.respondWith(caches.match(e.request).then(r => r || fetch(e.request).then(res => { const copie = res.clone(); caches.open(VERSION).then(c => c.put(e.request, copie)); return res; })));
  }
});
