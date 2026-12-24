/**
 * Large-library check for the bookshelf: 2,000 one-file books in a new library on the legacy server, then each app
 * scrolls its bookshelf to the end in 20 steps at both viewports. Recorded per run: the `/items?` page requests, the
 * summed `longtask` durations and `performance.memory.usedJSHeapSize` after the scroll.
 * Pass: the same request count as legacy; long tasks and heap at most legacy × 1.2.
 *
 * Needs what run.ts needs (legacy build, FFMPEG_PATH/FFPROBE_PATH, Playwright's Chromium).
 * Run: `bun client/scripts/parity/large-library.ts [--books 2000]`. Output: client/.parity/large-library/results.json.
 * The generated media stays in a fresh temp dir (named in the output), which is never deleted.
 */
import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { chromium, type Browser } from '@playwright/test'
import { FIXTURE_USERS } from '../../../contract/fixtures/users.ts'
import { openAs } from './login.ts'
import { startParityServers } from './servers.ts'
import { VIEWPORTS, type App, type ViewportName } from './types.ts'

const { values } = parseArgs({ options: { books: { type: 'string', default: '2000' } } })
const BOOKS = Number(values.books)
if (!Number.isInteger(BOOKS) || BOOKS < 1) throw new Error('--books must be a positive integer')
const STEPS = 20
const CPU_SLOWDOWN = 4
const FIXTURE_MP3 = fileURLToPath(new URL('../../../contract/fixtures/media/books/Author One/Series A/Book 1/02.mp3', import.meta.url))
const outDir = fileURLToPath(new URL('../../.parity/large-library/', import.meta.url))
mkdirSync(outDir, { recursive: true })

interface Result {
  app: App
  viewport: ViewportName
  itemsRequests: number
  longTaskMs: number
  usedJSHeapSize: number
}

/** `Author <n>/Book <n>/` folders, each with a copy of one fixture mp3. Realpath: legacy scans with realpath (macOS /tmp is a symlink). */
function generateMedia(): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'abs-large-library-')))
  for (let n = 1; n <= BOOKS; n++) {
    const dir = join(root, `Author ${n}`, `Book ${n}`)
    mkdirSync(dir, { recursive: true })
    copyFileSync(FIXTURE_MP3, join(dir, 'audio.mp3'))
  }
  return root
}

async function rootToken(apiBase: string): Promise<string> {
  const res = await fetch(`${apiBase}/login`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-return-tokens': 'true' }, body: JSON.stringify(FIXTURE_USERS.root) })
  if (!res.ok) throw new Error(`POST /login: ${res.status}`)
  const { user } = (await res.json()) as { user: { accessToken?: string; token?: string } }
  return user.accessToken ?? user.token ?? ''
}

/** Creates the library (legacy starts a scan on create when the folder has content) and waits until every book is in. */
async function createLibrary(apiBase: string, mediaRoot: string): Promise<string> {
  const token = await rootToken(apiBase)
  const headers = { authorization: `Bearer ${token}`, 'content-type': 'application/json' }
  const res = await fetch(`${apiBase}/api/libraries`, { method: 'POST', headers, body: JSON.stringify({ name: 'Large Library', mediaType: 'book', folders: [{ fullPath: mediaRoot }] }) })
  if (!res.ok) throw new Error(`POST /api/libraries: ${res.status} ${await res.text()}`)
  const { id } = (await res.json()) as { id: string }
  await fetch(`${apiBase}/api/libraries/${id}/scan`, { method: 'POST', headers })
  const until = Date.now() + 15 * 60_000
  let total = 0
  while (Date.now() < until) {
    const page = (await (await fetch(`${apiBase}/api/libraries/${id}/items?limit=1`, { headers })).json()) as { total: number }
    total = page.total
    if (total >= BOOKS) return id
    await new Promise((r) => setTimeout(r, 2000))
  }
  throw new Error(`Scan did not finish: ${total}/${BOOKS} items after 15 min`)
}

async function measure(browser: Browser, app: App, origin: string, apiOrigin: string, basePath: string, libraryId: string, viewport: ViewportName): Promise<Result> {
  const context = await browser.newContext({ viewport: VIEWPORTS[viewport], deviceScaleFactor: 1, locale: 'en-US', timezoneId: 'UTC' })
  const page = await context.newPage()
  try {
    // 4× CPU slowdown (a mid-range phone): on a fast machine neither app has a task over 50 ms to compare
    const cdp = await context.newCDPSession(page)
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: CPU_SLOWDOWN })
    await page.addInitScript(() => {
      const w = window as unknown as { __longTaskMs: number }
      w.__longTaskMs = 0
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) w.__longTaskMs += entry.duration
      }).observe({ type: 'longtask', buffered: true })
    })
    let itemsRequests = 0
    const itemsPath = `${basePath}/api/libraries/${libraryId}/items?`
    page.on('request', (r) => {
      const u = new URL(r.url())
      if ((u.pathname + '?').startsWith(itemsPath) && u.search) itemsRequests++
    })
    await openAs(page, origin, apiOrigin, basePath, 'root', `/library/${libraryId}/bookshelf`)
    await page.locator('#book-card-0').waitFor({ timeout: 30_000 })
    await page.waitForTimeout(1000)
    // Real wheel input, so the scroll handlers run as page tasks (work inside a CDP evaluate is not reported as `longtask`)
    const shelf = page.locator('#bookshelf')
    const box = await shelf.boundingBox()
    if (!box) throw new Error('#bookshelf has no box')
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    const distance = await shelf.evaluate((el) => el.scrollHeight - el.clientHeight)
    for (let step = 1; step <= STEPS; step++) {
      await page.mouse.wheel(0, distance / STEPS)
      await page.waitForTimeout(400)
    }
    const atEnd = await shelf.evaluate((el) => Math.ceil(el.scrollTop + el.clientHeight) >= el.scrollHeight - 2)
    if (!atEnd) console.warn(`large-library: ${app} ${viewport} did not reach the end of the bookshelf`)
    await page.waitForTimeout(1500)
    const { longTaskMs, usedJSHeapSize } = await page.evaluate(() => ({
      longTaskMs: (window as unknown as { __longTaskMs: number }).__longTaskMs,
      usedJSHeapSize: (performance as unknown as { memory: { usedJSHeapSize: number } }).memory.usedJSHeapSize
    }))
    return { app, viewport, itemsRequests, longTaskMs: Math.round(longTaskMs), usedJSHeapSize }
  } finally {
    await context.close()
  }
}

const mediaRoot = generateMedia()
console.log(`large-library: ${BOOKS} books in ${mediaRoot}`)
const servers = await startParityServers({ server: 'legacy' })
// Precise heap numbers (Chromium rounds performance.memory without it)
const browser = await chromium.launch({ args: ['--enable-precise-memory-info'] })
const results: Result[] = []
try {
  const libraryId = await createLibrary(servers.legacyOrigin + servers.basePath, mediaRoot)
  console.log(`large-library: library ${libraryId} scanned`)
  for (const viewport of ['desktop', 'mobile'] as ViewportName[]) {
    for (const app of ['legacy', 'new'] as App[]) {
      const origin = app === 'legacy' ? servers.legacyOrigin : servers.clientOrigin
      const result = await measure(browser, app, origin, servers.legacyOrigin, servers.basePath, libraryId, viewport)
      results.push(result)
      console.log(`${viewport} ${app}: ${result.itemsRequests} /items requests, long tasks ${result.longTaskMs} ms, heap ${(result.usedJSHeapSize / 1e6).toFixed(1)} MB`)
    }
  }
} finally {
  await browser.close()
  await servers.stop()
}

let pass = true
for (const viewport of ['desktop', 'mobile'] as ViewportName[]) {
  const legacy = results.find((r) => r.app === 'legacy' && r.viewport === viewport)
  const next = results.find((r) => r.app === 'new' && r.viewport === viewport)
  if (!legacy || !next) continue
  const checks = { requests: next.itemsRequests === legacy.itemsRequests, longTasks: next.longTaskMs <= legacy.longTaskMs * 1.2, heap: next.usedJSHeapSize <= legacy.usedJSHeapSize * 1.2 }
  console.log(
    `${viewport}: ${Object.entries(checks)
      .map(([k, ok]) => `${k} ${ok ? 'pass' : 'FAIL'}`)
      .join(', ')}`
  )
  pass &&= Object.values(checks).every(Boolean)
}
writeFileSync(`${outDir}results.json`, JSON.stringify({ books: BOOKS, steps: STEPS, cpuSlowdown: CPU_SLOWDOWN, mediaRoot, results, pass }, null, 2))
console.log(`large-library: ${pass ? 'PASS' : 'FAIL'} (${outDir}results.json)`)
process.exit(pass ? 0 : 1)
