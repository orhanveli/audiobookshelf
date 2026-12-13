/// <reference lib="webworker" />
// Replaces the legacy @nuxtjs/pwa worker at the same URL and scope. Legacy cached nothing the app relies on (one workbox
// precache entry for the start URL), so this worker caches nothing, clears every cache it finds and has no fetch handler.
import { CLIENT_VERSION } from './config'

declare const self: ServiceWorkerGlobalScope

self.addEventListener('install', () => {
  void self.skipWaiting()
})

self.addEventListener('activate', (event) => {
  event.waitUntil(Promise.all([self.clients.claim(), caches.keys().then((keys) => Promise.all(keys.map((k) => caches.delete(k))))]))
})

self.addEventListener('message', (event) => {
  if (event.data?.type === 'version') event.source?.postMessage(CLIENT_VERSION)
})
