import { fileURLToPath } from 'node:url'
import { expect, test, type Page } from '@playwright/test'
import { startSwapServer } from '../scripts/sw-swap-server.ts'

const LEGACY_DIST = fileURLToPath(new URL('../../legacy/client/dist', import.meta.url))
const CLIENT_DIST = fileURLToPath(new URL('../dist', import.meta.url))
const WORKBOX_DIR = fileURLToPath(new URL('../../legacy/client/node_modules/workbox-cdn/workbox/', import.meta.url))

/** What the active worker answers to `{ type: 'version' }`, or null if it does not answer within a second. */
const workerVersion = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<string | null>((resolve) => {
        const controller = navigator.serviceWorker.controller
        if (!controller) return resolve(null)
        const timer = setTimeout(() => resolve(null), 1000)
        navigator.serviceWorker.addEventListener('message', (e) => (clearTimeout(timer), resolve(e.data as string)), { once: true })
        controller.postMessage({ type: 'version' })
      })
  )

test('the new worker replaces the legacy one on the same URL and scope and clears its caches', async ({ context, page }) => {
  // The legacy worker loads workbox from jsDelivr; serve legacy's own copy so the check needs no network.
  await context.route('https://cdn.jsdelivr.net/npm/workbox-cdn@5.1.4/workbox/*', (route) => route.fulfill({ path: WORKBOX_DIR + new URL(route.request().url()).pathname.split('/').pop(), contentType: 'text/javascript' }))
  const server = await startSwapServer(LEGACY_DIST)
  try {
    await page.goto(`${server.origin}/audiobookshelf/`)
    await page.waitForFunction(() => navigator.serviceWorker.controller?.scriptURL.endsWith('/audiobookshelf/sw.js'))
    // Legacy precaches its start URL: there is something to clear.
    await expect.poll(() => page.evaluate(() => caches.keys())).not.toEqual([])
    expect(await workerVersion(page)).toBeNull()

    server.swap(CLIENT_DIST)
    await page.reload()

    await expect(page.locator('#app > *').first()).toBeAttached()
    await expect.poll(() => workerVersion(page)).toBe('2.39.0')
    expect(await page.evaluate(() => navigator.serviceWorker.controller?.scriptURL)).toBe(`${server.origin}/audiobookshelf/sw.js`)
    expect(await page.evaluate(async () => (await navigator.serviceWorker.getRegistration())?.scope)).toBe(`${server.origin}/audiobookshelf/`)
    await expect.poll(() => page.evaluate(() => caches.keys())).toEqual([])
  } finally {
    await server.stop()
  }
})
