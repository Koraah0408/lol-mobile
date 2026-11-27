// Service worker mínimo: permite instalar la app. No guarda nada en caché
// porque todos los datos vienen en vivo de tu PC.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', () => {});
