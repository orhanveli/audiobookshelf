/// <reference lib="webworker" />
// Replaces the legacy @nuxtjs/pwa worker at the same URL and scope. Legacy's only cache is a workbox precache of the start
// URL (`?standalone=true`), served cache-first (no runtime caches, no offline page). This worker caches nothing, deletes
// that cache only (other apps on the origin keep theirs), reloads an installed app that legacy opened on the cached page,
// and has no fetch handler.
import { CLIENT_VERSION } from './config'

declare const self: ServiceWorkerGlobalScope

self.addEventListener('install', () => {
  void self.skipWaiting()
})

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      await self.clients.claim()
      // Workbox 5 names its precache `workbox-precache-v2-<scope>` (P4-R44). Deleted once, so the reload below runs once;
      // ordinary tabs keep their page (P4-R42).
      if (!(await caches.delete(`workbox-precache-v2-${self.registration.scope}`))) return
      const windows = await self.clients.matchAll({ type: 'window' })
      // Not awaited: the navigation's request waits for this activation to finish.
      for (const c of windows) if (new URL(c.url).searchParams.has('standalone')) c.navigate(c.url).catch(() => {})
    })()
  )
})

self.addEventListener('message', (event) => {
  if (event.data?.type === 'version') event.source?.postMessage(CLIENT_VERSION)
})
