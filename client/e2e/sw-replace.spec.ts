import { fileURLToPath } from 'node:url'
import { expect, test, type BrowserContext, type Page } from '@playwright/test'
import { bunChild } from './bun-child.ts'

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

// The legacy worker loads workbox from jsDelivr; serve legacy's own copy so the check needs no network.
const serveWorkbox = (context: BrowserContext) => context.route('https://cdn.jsdelivr.net/npm/workbox-cdn@5.1.4/workbox/*', (route) => route.fulfill({ path: WORKBOX_DIR + new URL(route.request().url()).pathname.split('/').pop(), contentType: 'text/javascript' }))

/** The legacy server with the legacy client; `swap` replaces it with the Bun server on the same origin. */
async function startSwapServers() {
  const child = bunChild('swap-servers.ts')
  const { origin } = await child.next<{ origin: string }>()
  const swap = async () => {
    const swapped = child.next()
    child.send('swap')
    await swapped
  }
  return { origin, swap, stop: child.stop }
}

test('the new worker replaces the legacy one on the same URL and scope and clears only its cache', async ({ context, page }) => {
  await serveWorkbox(context)
  const server = await startSwapServers()
  try {
    await page.goto(`${server.origin}/audiobookshelf/`)
    await page.waitForFunction(() => navigator.serviceWorker.controller?.scriptURL.endsWith('/audiobookshelf/sw.js'))
    // Legacy precaches its start URL: there is something to clear.
    await expect.poll(() => page.evaluate(() => caches.keys())).not.toEqual([])
    expect(await workerVersion(page)).toBeNull()
    // Another app under the same origin: its cache is not legacy's and must survive (P4-R44).
    await page.evaluate(async () => (await caches.open('other-app')).put('/other-app/x', new Response('x')))

    await server.swap()
    await page.reload()

    await expect(page.locator('#app > *').first()).toBeAttached()
    await expect.poll(() => workerVersion(page)).toBe('2.39.0')
    expect(await page.evaluate(() => navigator.serviceWorker.controller?.scriptURL)).toBe(`${server.origin}/audiobookshelf/sw.js`)
    expect(await page.evaluate(async () => (await navigator.serviceWorker.getRegistration())?.scope)).toBe(`${server.origin}/audiobookshelf/`)
    await expect.poll(() => page.evaluate(() => caches.keys())).toEqual(['other-app'])
  } finally {
    await server.stop()
  }
})

test('an installed PWA opened on the start URL legacy served from its cache is reloaded into the new client', async ({ context, page }) => {
  await serveWorkbox(context)
  const server = await startSwapServers()
  const start = `${server.origin}/audiobookshelf/?standalone=true`
  try {
    await page.goto(start)
    await page.waitForFunction(() => navigator.serviceWorker.controller?.scriptURL.endsWith('/audiobookshelf/sw.js'))
    const cachedUrls = () => page.evaluate(async () => (await Promise.all((await caches.keys()).map(async (k) => (await (await caches.open(k)).keys()).map((r) => r.url)))).flat())
    await expect.poll(async () => (await cachedUrls()).some((u) => u.includes('standalone=true'))).toBe(true)

    await server.swap()
    // Legacy's worker answers the start URL from its precache, so this first launch gets the old page.
    await page.goto(start)

    await expect.poll(() => workerVersion(page)).toBe('2.39.0')
    await expect(page.locator('#app > *').first()).toBeAttached()
    await expect(page.locator('#__nuxt')).toHaveCount(0)
  } finally {
    await server.stop()
  }
})
