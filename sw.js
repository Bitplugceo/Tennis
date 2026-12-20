/* Tennis Engine service worker: lets the page be added to the home screen and open offline.
   Only the page shell (this origin) is cached, network-first, so a new deploy is picked up on the next open.
   Worker API calls (fixtures, lines, picks) and every other origin always go to the network, never the cache. */
const SHELL = "tn-shell-v3";
self.addEventListener("install", (e) => { self.skipWaiting(); e.waitUntil(caches.open(SHELL).then((c) => c.addAll(["./", "manifest.webmanifest", "icons/app-192.png"]).catch(() => {}))); });
self.addEventListener("activate", (e) => { e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== SHELL && k.indexOf("tn-shell-") === 0).map((k) => caches.delete(k)))).then(() => self.clients.claim())); }); /* only this file's own old shells: the site is shared by four engines, and sw-app.js keeps tn-app-v2 */
self.addEventListener("fetch", (e) => {
  const u = new URL(e.request.url);
  if (e.request.method !== "GET" || u.origin !== self.location.origin) return;
  e.respondWith(fetch(e.request).then((res) => { if (res.ok) { const copy = res.clone(); caches.open(SHELL).then((c) => c.put(e.request, copy)).catch(() => {}); } return res; }).catch(() => caches.match(e.request).then((r) => r || caches.match("./"))));
});
