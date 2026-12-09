import { Database } from 'bun:sqlite'
import { fileURLToPath } from 'node:url'
import type { Page } from '@playwright/test'
import type { App, ParityRoute } from '../types.ts'

// Ids from the contract fixture (contract/fixtures/data), read at load so a fixture rebuild does not break the routes.
const db = new Database(fileURLToPath(new URL('../../../../contract/fixtures/data/config/absdatabase.sqlite', import.meta.url)), { readonly: true })
const one = <T>(sql: string) => {
  const row = db.query(sql).get() as T | null
  if (!row) throw new Error(`parity bookshelf: the fixture has no row for ${sql}`)
  return row
}
const { id: LIBRARY } = one<{ id: string }>("SELECT id FROM libraries WHERE mediaType = 'book' ORDER BY displayOrder LIMIT 1")
const { id: SERIES } = one<{ id: string }>(`SELECT id FROM series WHERE libraryId = '${LIBRARY}' ORDER BY name LIMIT 1`)
db.close()

const base = `/library/${LIBRARY}`
// Legacy marks test hooks with `cy-id`, this client with `data-testid`.
const hook = (app: App, id: string) => (app === 'legacy' ? `[cy-id="${id}"]` : `[data-testid="${id}"]`)

/** Reloads through the login page with `bookshelfView`/`homeBookshelfView` DETAIL in the authorize answer (both apps read server settings there). */
async function detailView(page: Page) {
  await page.route('**/api/authorize', async (route) => {
    const response = await route.fetch()
    const json = (await response.json()) as { serverSettings: Record<string, unknown> }
    json.serverSettings.bookshelfView = 1
    json.serverSettings.homeBookshelfView = 1
    await route.fulfill({ response, json })
  })
  const url = new URL(page.url())
  const target = url.pathname + url.search
  const basePath = target.slice(0, target.indexOf('/library/'))
  await page.goto(`${url.origin}${basePath}/login?redirect=${encodeURIComponent(target.slice(basePath.length))}`)
  await page.waitForURL((u) => !u.pathname.endsWith('/login'), { timeout: 15_000 })
}

const firstCard = (page: Page) => page.locator('#book-card-0')

export const routes: ParityRoute[] = [
  { name: 'home', path: base, actor: 'root' },
  { name: 'home-detail', path: base, actor: 'root', prepare: detailView },
  { name: 'home-restricted', path: base, actor: 'restricted' },
  { name: 'bookshelf', path: `${base}/bookshelf`, actor: 'root' },
  { name: 'bookshelf-detail', path: `${base}/bookshelf`, actor: 'root', prepare: detailView },
  { name: 'bookshelf-restricted', path: `${base}/bookshelf`, actor: 'restricted' },
  { name: 'series', path: `${base}/bookshelf/series`, actor: 'root' },
  { name: 'collections', path: `${base}/bookshelf/collections`, actor: 'root' },
  { name: 'playlists', path: `${base}/bookshelf/playlists`, actor: 'root' },
  { name: 'authors', path: `${base}/bookshelf/authors`, actor: 'root' },
  { name: 'series-detail', path: `${base}/series/${SERIES}`, actor: 'root' },
  { name: 'series-detail-view', path: `${base}/series/${SERIES}`, actor: 'root', prepare: detailView },
  {
    name: 'series-card-more-menu',
    path: `${base}/series/${SERIES}`,
    actor: 'root',
    viewports: ['desktop'],
    prepare: async (page, app) => {
      await firstCard(page).hover()
      await firstCard(page).locator(hook(app, 'moreButton')).click()
    }
  },
  { name: 'search', path: `${base}/search?q=book`, actor: 'root' },
  { name: 'narrators', path: `${base}/narrators`, actor: 'root' },
  { name: 'stats', path: `${base}/stats`, actor: 'root' },
  // The toolbar holds the filter select, then the sort select (desktop: the mobile toolbar hides them behind tabs too, same order)
  { name: 'filter-menu', path: `${base}/bookshelf`, actor: 'root', viewports: ['desktop'], prepare: (page) => page.locator('#toolbar button').nth(0).click() },
  { name: 'sort-menu', path: `${base}/bookshelf`, actor: 'root', viewports: ['desktop'], prepare: (page) => page.locator('#toolbar button').nth(1).click() },
  { name: 'card-hover', path: `${base}/bookshelf`, actor: 'root', viewports: ['desktop'], prepare: (page) => firstCard(page).hover() },
  {
    name: 'card-more-menu',
    path: `${base}/bookshelf`,
    actor: 'root',
    viewports: ['desktop'],
    prepare: async (page, app) => {
      await firstCard(page).hover()
      await firstCard(page).locator(hook(app, 'moreButton')).click()
    }
  },
  {
    name: 'batch-selection',
    path: `${base}/bookshelf`,
    actor: 'root',
    viewports: ['desktop'],
    prepare: async (page, app) => {
      for (const index of [0, 1]) {
        const card = page.locator(`#book-card-${index}`)
        await card.hover()
        await card.locator(hook(app, 'selectedRadioButton')).click()
      }
      // Park the mouse so no card keeps its hover overlay
      await page.mouse.move(1, 1)
    }
  }
]
