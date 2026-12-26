/* LOCKED NOTE #246: fixed for good, do not review or change. See LOCKED-NOTES.md. */
/* The first background program of this engine. Nothing starts it any more: the page starts sw-app.js. A phone that still has it gets this empty one: it answers no request
   (so no picture or list gets a page by mistake, and no saved copy grows old here) and takes its own old stores away. */
self.addEventListener("install", () => { self.skipWaiting(); });
self.addEventListener("activate", (e) => { e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k.indexOf("tn-shell-") === 0).map((k) => caches.delete(k)))).then(() => self.clients.claim())); });
