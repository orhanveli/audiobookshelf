import { Database } from 'bun:sqlite'
import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Page } from '@playwright/test'
import { FIXTURE_USERS } from '../../../../contract/fixtures/users.ts'
import type { App, ParityRoute } from '../types.ts'

// The fixture's book library holds the only epub ("Ebook Only"); pdf and cbz samples go into a scratch library made per run.
const db = new Database(fileURLToPath(new URL('../../../../contract/fixtures/data/config/absdatabase.sqlite', import.meta.url)), { readonly: true })
const row = db.query("SELECT id FROM libraries WHERE mediaType = 'book' ORDER BY displayOrder LIMIT 1").get() as { id: string } | null
db.close()
if (!row) throw new Error('parity reader: the fixture has no book library')
const LIBRARY = row.id
const assets = fileURLToPath(new URL('../assets/', import.meta.url))

const hook = (app: App, id: string) => (app === 'legacy' ? `[cy-id="${id}"]` : `[data-testid="${id}"]`)

/** `origin + basePath` of the app the page shows (the API is reachable through either app's origin). */
function appBase(page: Page): string {
  const url = new URL(page.url())
  return url.origin + url.pathname.slice(0, url.pathname.indexOf('/library/'))
}

/** By server: each app may have its own. */
const scratch = new Map<string, Promise<string>>()

/** Once per server: a book library on a temp folder holding the sample pdf and cbz, scanned; resolves with its id. */
function scratchLibrary(base: string): Promise<string> {
  const existing = scratch.get(base)
  if (existing) return existing
  const created = (async () => {
    // realpath: the scanner compares real paths (macOS `/var` is a link to `/private/var`).
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'abs-parity-readers-')))
    process.on('exit', () => rmSync(dir, { recursive: true, force: true }))
    for (const [title, file] of [
      ['Parity Pdf', 'sample.pdf'],
      ['Parity Comic', 'sample.cbz']
    ]) {
      mkdirSync(join(dir, 'Parity Author', title), { recursive: true })
      copyFileSync(join(assets, file), join(dir, 'Parity Author', title, file))
    }
    const login = await fetch(`${base}/login`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-return-tokens': 'true' }, body: JSON.stringify(FIXTURE_USERS.root) })
    const { user } = (await login.json()) as { user: { accessToken?: string; token?: string } }
    const headers = { 'content-type': 'application/json', authorization: `Bearer ${user.accessToken ?? user.token}` }
    const res = await fetch(`${base}/api/libraries`, { method: 'POST', headers, body: JSON.stringify({ name: 'Parity readers', folders: [{ fullPath: dir }], mediaType: 'book', icon: 'database', provider: 'google' }) })
    if (!res.ok) throw new Error(`parity reader: create library: ${res.status} ${await res.text()}`)
    const { id } = (await res.json()) as { id: string }
    await fetch(`${base}/api/libraries/${id}/scan`, { method: 'POST', headers })
    let last = ''
    for (let i = 0; i < 100; i++) {
      const res = await fetch(`${base}/api/libraries/${id}/items`, { headers })
      const text = await res.text()
      last = `${res.status} ${text.slice(0, 200)}`
      if (res.ok && (JSON.parse(text) as { total: number }).total >= 2) return id
      await new Promise((r) => setTimeout(r, 200))
    }
    throw new Error(`parity reader: the scratch library in ${dir} did not scan its two samples; last items answer: ${last}`)
  })()
  scratch.set(base, created)
  return created
}

/** Hovers the bookshelf cards and clicks the read button of the `nth` one that shows it (0: the first ebook-only book). */
async function clickReadButton(page: Page, app: App, nth: number) {
  const cards = page.locator('[id^="book-card-"]')
  await cards.first().waitFor()
  for (let i = 0; i < (await cards.count()); i++) {
    const card = cards.nth(i)
    await card.hover()
    const read = card.locator(hook(app, 'readButton'))
    if ((await read.isVisible()) && nth-- === 0) {
      await read.locator('div').first().click()
      await page.locator('#reader').waitFor()
      await page.mouse.move(1, 1)
      return
    }
  }
  throw new Error(`parity reader: no card with a read button on ${page.url()}`)
}

const settled = { timeout: 15_000 }

/** epubjs has drawn the book: the content iframe's body has text and its paginated column width. */
const epubDrawn = (page: Page) =>
  page.waitForFunction(
    () => {
      const doc = document.querySelector<HTMLIFrameElement>('#viewer iframe')?.contentDocument
      return !!doc?.body?.innerText.trim() && getComputedStyle(doc.body).columnWidth !== 'auto'
    },
    null,
    settled
  )
/** pdf.js has painted the page: the canvas has a size and an opaque centre pixel. */
const pdfDrawn = (page: Page) =>
  page.waitForFunction(
    () => {
      const c = document.querySelector<HTMLCanvasElement>('#reader canvas')
      return !!c?.width && !!c.height && c.getContext('2d')!.getImageData(c.width >> 1, c.height >> 1, 1, 1).data[3] > 0
    },
    null,
    settled
  )
/** The comic page image has decoded. */
const comicDrawn = (page: Page) =>
  page.waitForFunction(
    () => {
      const img = document.querySelector<HTMLImageElement>('#reader img')
      return !!img?.complete && img.naturalWidth > 0
    },
    null,
    settled
  )

/** Opens the reader on the `nth` ebook-only card of `library` (default: the fixture's only one, the epub). */
async function openReader(page: Page, app: App, drawn: (page: Page) => Promise<unknown>, library?: string, nth = 0) {
  if (library) {
    await page.goto(`${appBase(page)}/library/${library}/bookshelf`)
    await page.waitForURL((u) => u.pathname.endsWith(`/library/${library}/bookshelf`), { timeout: 15_000 })
  }
  await clickReadButton(page, app, nth)
  await drawn(page)
}

const epub = (page: Page, app: App) => openReader(page, app, epubDrawn)

/** Picks the epub theme in the settings modal, then closes it with a backdrop click. */
const theme = (name: 'Sepia' | 'Light') => async (page: Page, app: App) => {
  await epub(page, app)
  await page.getByRole('button', { name: 'Ereader settings' }).click()
  await page.getByRole('button', { name, exact: true }).click()
  await page.mouse.click(20, page.viewportSize()!.height - 20)
  await page.getByRole('button', { name: 'Light', exact: true }).waitFor({ state: 'hidden' })
}

/** Opens the player on the first card with a play button (Book 1, the fixture's audiobook), paused, then the reader. */
async function withPlayer(page: Page, app: App) {
  const cards = page.locator('[id^="book-card-"]')
  await cards.first().waitFor()
  for (let i = 0; i < (await cards.count()); i++) {
    const card = cards.nth(i)
    await card.hover()
    const play = card.locator(hook(app, 'playButton'))
    if (await play.isVisible()) {
      await play.locator('div').first().click()
      break
    }
  }
  const player = page.locator('#mediaPlayerContainer')
  await player.waitFor({ state: 'visible' })
  const pause = player.locator('button[aria-label="Pause"]')
  if (
    await pause.waitFor({ timeout: 10_000 }).then(
      () => true,
      () => false
    )
  )
    await pause.click()
  await epub(page, app)
}

const bookshelf = `/library/${LIBRARY}/bookshelf`

export const routes: ParityRoute[] = [
  { name: 'epub-dark', path: bookshelf, actor: 'user', prepare: epub },
  { name: 'epub-sepia', path: bookshelf, actor: 'user', prepare: theme('Sepia') },
  { name: 'epub-light', path: bookshelf, actor: 'user', prepare: theme('Light') },
  {
    name: 'epub-settings',
    path: bookshelf,
    actor: 'user',
    prepare: async (page, app) => {
      await epub(page, app)
      await page.getByRole('button', { name: 'Ereader settings' }).click()
      await page.getByRole('button', { name: 'Light', exact: true }).waitFor()
    }
  },
  {
    name: 'epub-toc',
    path: bookshelf,
    actor: 'user',
    prepare: async (page, app) => {
      await epub(page, app)
      await page.getByRole('button', { name: 'Table of contents menu' }).click()
      await page.locator('.translate-x-0', { has: page.getByRole('button', { name: 'Close table of contents' }) }).waitFor()
    }
  },
  { name: 'epub-player-open', path: bookshelf, actor: 'user', prepare: withPlayer },
  // Title order in the scratch library: "Parity 1" (the cbz, titled by its ComicInfo.xml), then "Parity Pdf".
  { name: 'comic', path: bookshelf, actor: 'user', prepare: async (page, app) => openReader(page, app, comicDrawn, await scratchLibrary(appBase(page)), 0) },
  { name: 'pdf', path: bookshelf, actor: 'user', prepare: async (page, app) => openReader(page, app, pdfDrawn, await scratchLibrary(appBase(page)), 1) }
]
