import type { Page } from '@playwright/test'
import type { ParityRoute } from '../types.ts'

// Contract fixture items (contract/fixtures/data). Book 1: no cover, `user` progress, open share and RSS feed.
const BOOK_1 = '7ae8a326-77b4-473d-910c-7a76794365a2'
const BOOK_SOLO = '9275ed7d-aa96-41ba-a0dd-f71f665031c8'
const EBOOK_ONLY = '5bab53d8-f202-4a23-b4b8-c8c598d90075'
const PODCAST = '24f6941e-d8ee-47ac-8d26-e329fb6e1e7c'

const clickText = (page: Page, text: string) => page.getByText(text, { exact: true }).first().click()

async function moreMenu(page: Page, item: string) {
  await page.getByRole('button', { name: 'More', exact: true }).first().click()
  await page.getByRole('menuitem', { name: item, exact: true }).click()
}

async function expandTables(page: Page) {
  for (const header of ['Chapters', 'Audio Tracks', 'Ebook Files', 'Library Files']) {
    const bar = page.getByText(header, { exact: true })
    if (await bar.count()) await bar.first().click()
  }
}

export const routes: ParityRoute[] = [
  { name: 'book-progress', path: `/item/${BOOK_1}`, actor: 'user' },
  { name: 'book-no-cover', path: `/item/${BOOK_1}`, actor: 'root' },
  { name: 'book-cover-guest', path: `/item/${BOOK_SOLO}`, actor: 'guest' },
  { name: 'ebook-only', path: `/item/${EBOOK_ONLY}`, actor: 'root' },
  { name: 'podcast', path: `/item/${PODCAST}`, actor: 'root' },
  // The filter select is Task 4's (a stub until it merges); legacy opens its menu.
  { name: 'podcast-filter-open', path: `/item/${PODCAST}`, actor: 'root', prepare: (page) => clickText(page, 'Incomplete') },
  { name: 'podcast-user', path: `/item/${PODCAST}`, actor: 'user' },
  { name: 'book-tables-expanded', path: `/item/${BOOK_1}`, actor: 'root', prepare: expandTables },
  { name: 'ebook-tables-expanded', path: `/item/${EBOOK_ONLY}`, actor: 'root', prepare: expandTables },
  { name: 'share-modal', path: `/item/${BOOK_1}`, actor: 'root', prepare: (page) => moreMenu(page, 'Share') },
  { name: 'rss-modal', path: `/item/${BOOK_1}`, actor: 'root', prepare: (page) => moreMenu(page, 'Open RSS Feed') },
  { name: 'rss-modal-user', path: `/item/${BOOK_1}`, actor: 'user', prepare: (page) => moreMenu(page, 'Open RSS Feed') },
  { name: 'raw-cover-modal', path: `/item/${BOOK_SOLO}`, actor: 'root', prepare: (page) => page.locator('#item-page-wrapper img').first().click() },
  {
    name: 'audio-file-data-modal',
    path: `/item/${BOOK_1}`,
    actor: 'root',
    prepare: async (page) => {
      await clickText(page, 'Library Files')
      await page.locator('tr', { hasText: '.mp3' }).first().getByRole('button', { name: 'More', exact: true }).click()
      await page.getByRole('menuitem', { name: 'More Info', exact: true }).click()
    }
  }
]
