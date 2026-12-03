// Service Worker der Handy-App: hält nur die App-Dateien offline bereit, NIE Daten aus dem Lead Generator.
// Bei einer neuen Version CACHE hochzählen, dann laden alle Handys die neuen Dateien.
var CACHE = 'ne-leads-v21';
var SHELL = ['./', 'index.html', 'app.js', 'config.js', 'manifest.webmanifest',
  'icons/icon-192.png', 'icons/icon-512.png', 'icons/apple-touch-icon.png', 'icons/favicon-32.png', 'icons/nexi.jpg', 'icons/nexi-192.png', 'icons/logo-knot.png'];

self.addEventListener('install', function (e) {
  e.waitUntil(caches.open(CACHE).then(function (c) { return c.addAll(SHELL); }).then(function () { return self.skipWaiting(); }));
});
self.addEventListener('activate', function (e) {
  e.waitUntil(caches.keys().then(function (keys) {
    return Promise.all(keys.filter(function (k) { return k !== CACHE; }).map(function (k) { return caches.delete(k); }));
  }).then(function () { return self.clients.claim(); }));
});
// Netz zuerst (damit Updates sofort ankommen), Cache nur als Rückfall ohne Verbindung.
self.addEventListener('fetch', function (e) {
  var req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== self.location.origin) return;
  // cache: 'no-cache' = beim Server nachfragen statt bis zu 10 Min. aus dem Browser-Speicher (GitHub Pages) zu laden.
  e.respondWith(fetch(req, { cache: 'no-cache' }).then(function (res) {
    var copy = res.clone();
    caches.open(CACHE).then(function (c) { c.put(req, copy); });
    return res;
  }).catch(function () { return caches.match(req).then(function (r) { return r || caches.match('index.html'); }); }));
});

// H13 (02.12.2026): Push-Mitteilungen von Nexi (Firebase Cloud Messaging, nur Daten-Nachrichten).
// Jede Push-Nachricht zeigt immer eine Mitteilung (Pflicht auf dem iPhone). Den Volltext holt die App beim Antippen.
self.addEventListener('push', function (e) {
  var p = {};
  try { p = e.data ? e.data.json() : {}; } catch (x) { p = { data: { body: e.data ? e.data.text() : '' } }; }
  var d = p.data || {}, n = p.notification || {};
  var title = d.title || n.title || 'Nexi';
  var opts = {
    body: d.body || n.body || '',
    icon: 'icons/nexi-192.png',
    tag: d.id || undefined,
    data: { id: d.id || '' }
  };
  e.waitUntil(self.registration.showNotification(title, opts));
});

self.addEventListener('notificationclick', function (e) {
  e.notification.close();
  var id = (e.notification.data && e.notification.data.id) || '';
  var url = new URL('./' + (id ? '?push=' + encodeURIComponent(id) : ''), self.registration.scope).href;
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function (list) {
    for (var i = 0; i < list.length; i++) {
      var c = list[i];
      if ('focus' in c) {
        c.postMessage({ type: 'nexi-push', id: id });
        return c.focus();
      }
    }
    return self.clients.openWindow(url);
  }));
});
