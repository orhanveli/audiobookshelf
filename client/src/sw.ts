/// <reference lib="webworker" />
// Replaces the legacy @nuxtjs/pwa worker at the same URL and scope. Legacy's only cache entry is a workbox precache of the
// start URL (`?standalone=true`), served cache-first, so this worker caches nothing, clears every cache it finds, reloads
// an installed app that the legacy worker opened on that cached page, and has no fetch handler.
import { CLIENT_VERSION } from './config'

declare const self: ServiceWorkerGlobalScope

self.addEventListener('install', () => {
  void self.skipWaiting()
})

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      await self.clients.claim()
      const keys = await caches.keys()
      await Promise.all(keys.map((k) => caches.delete(k)))
      // Caches exist only in a browser coming from legacy, so this runs once. Ordinary tabs keep their page (P4-R42).
      if (!keys.length) return
      const windows = await self.clients.matchAll({ type: 'window' })
      // Not awaited: the navigation's request waits for this activation to finish.
      for (const c of windows) if (new URL(c.url).searchParams.has('standalone')) c.navigate(c.url).catch(() => {})
    })()
  )
})

self.addEventListener('message', (event) => {
  if (event.data?.type === 'version') event.source?.postMessage(CLIENT_VERSION)
})
