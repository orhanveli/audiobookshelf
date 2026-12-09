import type { Page } from '@playwright/test'
import type { ParityRoute } from '../types.ts'

// Contract fixture items (contract/fixtures/data). Book 1: no cover, `user` progress, open share and RSS feed. Book Solo: cover, explicit.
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
  // Each click scrolls mid slide transition (legacy: 0.1 s in), so the offset differs per app: let the tables settle, then show the bottom in both.
  await page.waitForTimeout(300)
  await page.locator('#item-page-wrapper').evaluate((el) => el.scrollTo(0, el.scrollHeight))
}

export const routes: ParityRoute[] = [
  { name: 'book-progress', path: `/item/${BOOK_1}`, actor: 'user' },
  { name: 'book-no-cover', path: `/item/${BOOK_1}`, actor: 'root' },
  // Book Solo is explicit: the guest may not open it (both apps redirect to /), the user may.
  { name: 'book-cover', path: `/item/${BOOK_SOLO}`, actor: 'user' },
  { name: 'book-guest', path: `/item/${BOOK_1}`, actor: 'guest' },
  { name: 'ebook-only', path: `/item/${EBOOK_ONLY}`, actor: 'root' },
  { name: 'podcast', path: `/item/${PODCAST}`, actor: 'root' },
  // The filter select is Task 4's: a stub that renders nothing until Task 4 merges, so the new app skips the click till then.
  {
    name: 'podcast-filter-open',
    path: `/item/${PODCAST}`,
    actor: 'root',
    prepare: async (page, app) => {
      if (app === 'new' && !(await page.getByText('Incomplete', { exact: true }).count())) return
      await clickText(page, 'Incomplete')
    }
  },
  { name: 'podcast-user', path: `/item/${PODCAST}`, actor: 'user' },
  { name: 'book-tables-expanded', path: `/item/${BOOK_1}`, actor: 'root', prepare: expandTables },
  { name: 'ebook-tables-expanded', path: `/item/${EBOOK_ONLY}`, actor: 'root', prepare: expandTables },
  { name: 'share-modal', path: `/item/${BOOK_1}`, actor: 'root', prepare: (page) => moreMenu(page, 'Share') },
  { name: 'rss-modal', path: `/item/${BOOK_1}`, actor: 'root', prepare: (page) => moreMenu(page, 'Open RSS Feed') },
  { name: 'rss-modal-user', path: `/item/${BOOK_1}`, actor: 'user', prepare: (page) => moreMenu(page, 'Open RSS Feed') },
  // The cover's centre is the play button: click a corner.
  {
    name: 'raw-cover-modal',
    path: `/item/${BOOK_SOLO}`,
    actor: 'root',
    prepare: (page) =>
      page
        .locator('#item-page-wrapper img')
        .first()
        .click({ position: { x: 10, y: 10 } })
  },
  {
    name: 'audio-file-data-modal',
    path: `/item/${BOOK_1}`,
    actor: 'root',
    prepare: async (page) => {
      await clickText(page, 'Library Files')
      // Let legacy's slide transition finish, then scroll to the bottom: legacy's inline menu opens below the row and
      // would make the menu-item click scroll further than the new app's viewport-bound menu.
      await page.waitForTimeout(300)
      await page.locator('#item-page-wrapper').evaluate((el) => el.scrollTo(0, el.scrollHeight))
      // Legacy keeps the collapsed Audio Tracks rows in the DOM (hidden): pick the first visible .mp3 row.
      await page.locator('tr:visible', { hasText: '.mp3' }).first().getByRole('button', { name: 'More', exact: true }).click()
      await page.getByRole('menuitem', { name: 'More Info', exact: true }).click()
    }
  }
]
