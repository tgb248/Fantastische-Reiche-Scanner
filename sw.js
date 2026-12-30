// Macht die App offline nutzbar. Bei Änderungen an den Dateien VERSION erhöhen.
const VERSION = 'reiche-scanner-v8';
const DATEIEN = ['./',
  'index.html',
  'manifest.webmanifest',
  'vendor/opencv.js',
  'icons/icon-192.png',
  'icons/icon-512.png',
  'i18n/Messages.properties',
  'i18n/Messages_de.properties',
  'i18n/Messages_en.properties',
  'js/app.js',
  'js/bootstrap.bundle.min.js',
  'js/deck.js',
  'js/discard.js',
  'js/erkennung.js',
  'js/hand.js',
  'js/handlebars.min-v4.7.7.js',
  'js/jquery-3.6.0.min.js',
  'js/jquery.i18n.properties.min.js',
  'js/rahmen.js',
  'js/scanner.js',
  'js/speicher.js',
  'css/bootstrap.min.css',
  'css/scanner.css',
  'css/style.css',
  'sound/clear.mp3',
  'sound/click.mp3',
  'sound/magic.mp3',
  'sound/swoosh.mp3',
];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(VERSION).then(c => c.addAll(DATEIEN.map(d => new Request(d, { cache: 'reload' })))).then(() => self.skipWaiting()));
});
// Nur eigene alte Versionen löschen: Andere Apps derselben github.io-Adresse teilen sich den Speicher.
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(k => Promise.all(
    k.filter(n => n.startsWith('reiche-scanner-') && n !== VERSION).map(n => caches.delete(n))
  )).then(() => self.clients.claim()));
});
// Die 10 MB große Bilderkennung ändert sich nie und kommt direkt aus dem Speicher, der Rest zuerst aus dem Netz.
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return;
  if (e.request.url.includes('/karten.bin')) return;     // landet entschlüsselt in IndexedDB
  const gespeichert = () => caches.match(e.request, { ignoreSearch: true });
  // no-cache: beim Server nachfragen, sonst mischt der Browser nach einem Update alte und neue Dateien.
  const netz = () => fetch(e.request, { cache: 'no-cache' }).then(r => {
    if (r.ok && r.status === 200 && !new URL(e.request.url).search) {
      const kopie = r.clone();
      e.waitUntil(caches.open(VERSION).then(c => c.put(e.request, kopie)));
    }
    return r;
  });
  e.respondWith(e.request.url.includes('/vendor/')
    ? gespeichert().then(r => r || netz())
    : netz().catch(() => gespeichert().then(r => r || Response.error())));
});
