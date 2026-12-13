// Service worker for installing the dashboard as an app.
//
// It caches nothing: the dashboard is live data from the bridge, so every
// request goes to the network as usual. Chrome only needs a service worker
// with a fetch handler to offer "Install app".

self.addEventListener('install', () => self.skipWaiting())
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()))
self.addEventListener('fetch', (event) => {
  event.respondWith(fetch(event.request))
})
