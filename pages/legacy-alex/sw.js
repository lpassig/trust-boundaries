// Replace the offline worker at its original URL so installed copies reach the redirect.
self.addEventListener('install', event => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: 'window' });
    await caches.delete(`workbox-precache-v2-${self.registration.scope}`);
    await self.registration.unregister();
    for (const window of windows) {
      // Reload through the redirect page to preserve the browser URL's query and fragment.
      window.navigate(window.url).catch(() => {});
    }
  })());
});
