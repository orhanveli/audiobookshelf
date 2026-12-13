import { Database } from 'bun:sqlite'
import { fileURLToPath } from 'node:url'
import type { Page } from '@playwright/test'
import type { App, ParityRoute } from '../types.ts'

// Ids from the contract fixture (contract/fixtures/data), read at load so a fixture rebuild does not break the routes.
const db = new Database(fileURLToPath(new URL('../../../../contract/fixtures/data/config/absdatabase.sqlite', import.meta.url)), { readonly: true })
const one = <T>(sql: string) => {
  const row = db.query(sql).get() as T | null
  if (!row) throw new Error(`parity collections: the fixture has no row for ${sql}`)
  return row
}
const { id: LIBRARY } = one<{ id: string }>("SELECT id FROM libraries WHERE mediaType = 'book' ORDER BY displayOrder LIMIT 1")
const { id: COLLECTION } = one<{ id: string }>("SELECT id FROM collections WHERE name = 'Fixture Collection'")
const { id: EMPTY_COLLECTION } = one<{ id: string }>("SELECT id FROM collections WHERE name = 'Empty Collection'")
// Owned by `user` (two books) and by `admin` (one podcast episode).
const { id: PLAYLIST } = one<{ id: string }>("SELECT id FROM playlists WHERE name = 'Fixture Playlist'")
const { id: PODCAST_PLAYLIST } = one<{ id: string }>("SELECT id FROM playlists WHERE name = 'Podcast Playlist'")
const { id: AUTHOR } = one<{ id: string }>("SELECT id FROM authors WHERE name = 'Author One'")
// A book of the fixture collection: `user` has it in the fixture playlist, `root` has no playlist.
const { id: BOOK_ITEM } = one<{ id: string }>(`SELECT li.id FROM libraryItems li JOIN collectionBooks cb ON cb.bookId = li.mediaId WHERE cb.collectionId = '${COLLECTION}' ORDER BY cb."order" LIMIT 1`)
db.close()

// Legacy marks test hooks with `cy-id`, this client with `data-testid`.
const hook = (app: App, id: string) => (app === 'legacy' ? `[cy-id="${id}"]` : `[data-testid="${id}"]`)

async function moreMenu(page: Page, item: string) {
  await page.getByRole('button', { name: 'More', exact: true }).first().click()
  await page.getByRole('menuitem', { name: item, exact: true }).click()
}

/** Opens a modal and waits for its list request to settle (the run then waits for network idle too). */
const openAndPark = async (page: Page, open: () => Promise<unknown>) => {
  await open()
  await page.mouse.move(1, 1)
}

/** The first icon button (by its Material Symbols ligature) inside `scope`. */
const clickIcon = (page: Page, icon: string, scope = 'body') =>
  page
    .locator(`${scope} button`, { hasText: new RegExp(`^${icon}$`) })
    .first()
    .click()

async function batchCollections(page: Page, app: App) {
  for (const index of [0, 1]) {
    const card = page.locator(`#book-card-${index}`)
    await card.hover()
    await card.locator(hook(app, 'selectedRadioButton')).click()
  }
  await openAndPark(page, () => clickIcon(page, 'collections_bookmark'))
}

export const routes: ParityRoute[] = [
  { name: 'collection', path: `/collection/${COLLECTION}`, actor: 'root' },
  { name: 'collection-user', path: `/collection/${COLLECTION}`, actor: 'user' },
  { name: 'collection-empty', path: `/collection/${EMPTY_COLLECTION}`, actor: 'root' },
  { name: 'collection-menu', path: `/collection/${COLLECTION}`, actor: 'root', viewports: ['desktop'], prepare: (page) => page.getByRole('button', { name: 'More', exact: true }).first().click() },
  { name: 'collection-row-hover', path: `/collection/${COLLECTION}`, actor: 'root', viewports: ['desktop'], prepare: (page) => page.locator('#page-wrapper').getByRole('link', { name: 'Book 1', exact: true }).hover() },
  { name: 'collection-edit-modal', path: `/collection/${COLLECTION}`, actor: 'root', prepare: (page) => clickIcon(page, 'edit', '#page-wrapper') },
  { name: 'playlist', path: `/playlist/${PLAYLIST}`, actor: 'user' },
  { name: 'playlist-podcast', path: `/playlist/${PODCAST_PLAYLIST}`, actor: 'admin' },
  { name: 'playlist-edit-modal', path: `/playlist/${PLAYLIST}`, actor: 'user', prepare: (page) => clickIcon(page, 'edit', '#page-wrapper') },
  { name: 'author', path: `/author/${AUTHOR}`, actor: 'root' },
  { name: 'author-user', path: `/author/${AUTHOR}`, actor: 'user' },
  { name: 'author-edit-modal', path: `/author/${AUTHOR}`, actor: 'root', prepare: (page) => clickIcon(page, 'edit', '#page-wrapper') },
  // Every collection of the library is listed for everyone, and the fixture library has two: no empty collections list.
  { name: 'collections-modal', path: `/item/${BOOK_ITEM}`, actor: 'root', prepare: (page) => openAndPark(page, () => moreMenu(page, 'Collections')) },
  { name: 'collections-modal-batch', path: `/library/${LIBRARY}/bookshelf`, actor: 'root', viewports: ['desktop'], prepare: batchCollections },
  { name: 'playlists-modal-empty', path: `/item/${BOOK_ITEM}`, actor: 'root', prepare: (page) => openAndPark(page, () => moreMenu(page, 'Your Playlists')) },
  { name: 'playlists-modal', path: `/item/${BOOK_ITEM}`, actor: 'user', prepare: (page) => openAndPark(page, () => moreMenu(page, 'Your Playlists')) }
]
