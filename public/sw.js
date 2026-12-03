// Minimal service worker so the CRM can be installed as a desktop app.
// Always goes to the network — CRM data stays live, nothing is cached.
self.addEventListener('install', () => self.skipWaiting())
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()))
self.addEventListener('fetch', () => {})
