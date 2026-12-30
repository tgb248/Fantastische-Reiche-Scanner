// Macht die App offline nutzbar. Bei Änderungen an den Dateien VERSION erhöhen.
const VERSION = 'reiche-scanner-v2';
const DATEIEN = ['./',
  'index.html',
  'js/app.js',
  'js/erkennung.js',
  'js/rahmen.js',
  'js/speicher.js',
  'manifest.webmanifest',
  'punkte/css/bootstrap.min.css',
  'punkte/css/style.css',
  'punkte/i18n/Messages.properties',
  'punkte/i18n/Messages_de.properties',
  'punkte/i18n/Messages_en.properties',
  'punkte/index.html',
  'punkte/js/app.js',
  'punkte/js/bootstrap.bundle.min.js',
  'punkte/js/deck.js',
  'punkte/js/discard.js',
  'punkte/js/hand.js',
  'punkte/js/handlebars.min-v4.7.7.js',
  'punkte/js/jquery-3.6.0.min.js',
  'punkte/js/jquery.i18n.properties.min.js',
  'punkte/sound/clear.mp3',
  'punkte/sound/click.mp3',
  'punkte/sound/magic.mp3',
  'punkte/sound/swoosh.mp3',
  'stil.css',
  'vendor/opencv.js',
  'icons/icon-192.png',
  'icons/icon-512.png',
];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(VERSION).then(c => c.addAll(DATEIEN)).then(() => self.skipWaiting()));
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
  const gespeichert = () => caches.match(e.request, { ignoreSearch: true });
  const netz = () => fetch(e.request).then(r => {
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
