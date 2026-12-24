/**
 * Screenshot parity between the legacy client and this one: each route of an area is opened in both apps (the legacy
 * app on the legacy server, this one on the Bun server, or on the legacy server too with E2E_SERVER=legacy; same fixture
 * data), screenshotted at fixed viewports and diffed. Output: client/.parity/<area>/ with report.html.
 *
 * Needs the legacy build (see servers.ts), FFMPEG_PATH/FFPROBE_PATH and Playwright's Chromium.
 * Run: `bun client/scripts/parity/run.ts --area <name> [--route <name>] [--viewport desktop|mobile]`
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { chromium, type Browser, type Page, type Request } from '@playwright/test'
import pixelmatch from 'pixelmatch'
import { PNG } from 'pngjs'
import { openAs } from './login.ts'
import { renderReport, type ReportRow } from './report.ts'
import { parityServer, startParityServers } from './servers.ts'
import { LOCAL_ONLY_ARGS, VIEWPORTS, type App, type ParityRoute, type ViewportName } from './types.ts'

// Toasts and motion would make two otherwise equal screens differ.
const STABILIZE_CSS = `
[data-sonner-toaster], .Vue-Toastification__container { display: none !important; }
*, *::before, *::after { transition: none !important; animation: none !important; caret-color: transparent !important; }
/* Version label and update notice (side rail, config nav): legacy is v2.38.0, this fork v2.39.0 by design (P4-R10). */
.font-mono.underline, .font-mono.underline ~ * { visibility: hidden !important; }
`

const { values } = parseArgs({ options: { area: { type: 'string' }, route: { type: 'string' }, viewport: { type: 'string' } } })
if (!values.area || !/^[a-z0-9-]+$/.test(values.area)) {
  console.error('Usage: bun client/scripts/parity/run.ts --area <name> [--route <name>] [--viewport desktop|mobile]')
  process.exit(2)
}
if (values.viewport && !(values.viewport in VIEWPORTS)) {
  console.error(`--viewport must be one of ${Object.keys(VIEWPORTS).join(', ')}`)
  process.exit(2)
}
const area = values.area
const { routes } = (await import(`./routes/${area}.ts`)) as { routes: ParityRoute[] }
const selected = routes.filter((r) => !values.route || r.name === values.route)
if (!selected.length) {
  console.error(`No route ${values.route} in area ${area}: ${routes.map((r) => r.name).join(', ')}`)
  process.exit(2)
}

const outDir = fileURLToPath(new URL(`../../.parity/${area}/`, import.meta.url))
mkdirSync(outDir, { recursive: true })

/** Requests started and not yet finished or failed (WebSockets are not requests, so the socket does not count). */
function trackRequests(page: Page): Set<Request> {
  const open = new Set<Request>()
  page.on('request', (r) => open.add(r))
  page.on('requestfinished', (r) => open.delete(r))
  page.on('requestfailed', (r) => open.delete(r))
  return open
}

/**
 * No request open for 500 ms. `waitForLoadState('networkidle')` resolves at once once the page has reached it, so it
 * would miss what a `prepare` step fetches. Gives up after 10 s and names the requests still open, so a hanging or
 * long-lived request shows up in the output instead of silently slowing every capture.
 */
async function waitForQuietNetwork(page: Page, open: Set<Request>, label: string): Promise<void> {
  const until = Date.now() + 10_000
  let quietSince = Date.now()
  while (Date.now() < until) {
    if (open.size > 0) quietSince = Date.now()
    else if (Date.now() - quietSince >= 500) return
    await page.waitForTimeout(50)
  }
  const names = [...open].map((r) => `${r.method()} ${r.url()}`)
  console.warn(`parity: ${label}: ${names.length} request(s) still open after 10 s, capturing anyway:\n  ${names.join('\n  ')}`)
}

async function capture(browser: Browser, app: App, origin: string, apiOrigin: string, basePath: string, route: ParityRoute, viewport: ViewportName): Promise<Buffer> {
  const context = await browser.newContext({ viewport: VIEWPORTS[viewport], deviceScaleFactor: 1, locale: 'en-US', timezoneId: 'UTC' })
  const page: Page = await context.newPage()
  const openRequests = trackRequests(page)
  const label = `${route.name} ${viewport} (${app})`
  try {
    await openAs(page, origin, apiOrigin, basePath, route.actor, route.path)
    const settle = async () => {
      await waitForQuietNetwork(page, openRequests, label)
      await page.evaluate(() => document.fonts.ready)
    }
    await settle()
    await page.addStyleTag({ content: STABILIZE_CSS })
    // A prepare step (open a menu, type a search) may fetch data or load fonts: settle again after it.
    if (route.prepare) {
      await route.prepare(page, app, apiOrigin + basePath)
      await settle()
    }
    await page.waitForTimeout(300)
    return await page.screenshot()
  } finally {
    await context.close()
  }
}

const servers = await startParityServers({ server: parityServer() })
const browser = await chromium.launch({ args: LOCAL_ONLY_ARGS })
const rows: ReportRow[] = []
try {
  for (const route of selected) {
    const viewports = (route.viewports ?? (['desktop', 'mobile'] as ViewportName[])).filter((v) => !values.viewport || v === values.viewport)
    for (const viewport of viewports) {
      const base = `${route.name}-${viewport}`
      const legacyPng = PNG.sync.read(await capture(browser, 'legacy', servers.legacyOrigin, servers.legacyOrigin, servers.basePath, route, viewport))
      const newPng = PNG.sync.read(await capture(browser, 'new', servers.clientOrigin, servers.apiOrigin, servers.basePath, route, viewport))
      const { width, height } = legacyPng
      const diff = new PNG({ width, height })
      const mismatchedPixels = newPng.width === width && newPng.height === height ? pixelmatch(legacyPng.data, newPng.data, diff.data, width, height, { threshold: 0.1 }) : width * height
      writeFileSync(`${outDir}${base}-legacy.png`, PNG.sync.write(legacyPng))
      writeFileSync(`${outDir}${base}-new.png`, PNG.sync.write(newPng))
      writeFileSync(`${outDir}${base}-diff.png`, PNG.sync.write(diff))
      rows.push({ route: route.name, viewport, legacy: `${base}-legacy.png`, next: `${base}-new.png`, diff: `${base}-diff.png`, mismatchedPixels, totalPixels: width * height })
      console.log(`${base}: ${((mismatchedPixels / (width * height)) * 100).toFixed(2)}% differ`)
    }
  }
} finally {
  await browser.close()
  await servers.stop()
}
writeFileSync(`${outDir}report.html`, renderReport(area, rows))
console.log(`Report: ${outDir}report.html`)
