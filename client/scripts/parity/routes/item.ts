import type { Locator, Page } from '@playwright/test'
import type { App, ParityRoute } from '../types.ts'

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

type SlideWindow = Window & { slideSeen?: boolean }

/**
 * Opens a table by its header bar. The run turns CSS transitions off, but legacy's Vue `<transition name="slide">` still
 * holds `slide-enter*` (max-height 0) for a frame: legacy waits until those classes have appeared and then cleared, so
 * the page has its final height. An observer set before the click records them, so the wait can neither pass before Vue
 * applies them nor miss them between polls. The new app has no such transition.
 */
async function openTable(page: Page, app: App, bar: Locator) {
  if (app === 'new') return bar.click()
  await page.evaluate(() => {
    const w = window as SlideWindow
    w.slideSeen = false
    const observer = new MutationObserver(() => {
      if (!document.querySelector('[class*="slide-enter"]')) return
      w.slideSeen = true
      observer.disconnect()
    })
    observer.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['class'] })
  })
  await bar.click()
  await page.waitForFunction(() => (window as SlideWindow).slideSeen && !document.querySelector('[class*="slide-enter"], [class*="slide-leave"]'))
}

/** Both apps captured at the scroll container's max scroll. */
const scrollToBottom = (page: Page) => page.locator('#item-page-wrapper').evaluate((el) => el.scrollTo(0, el.scrollHeight))

async function expandTables(page: Page, app: App) {
  for (const header of ['Chapters', 'Audio Tracks', 'Ebook Files', 'Library Files']) {
    const bar = page.getByText(header, { exact: true })
    if (await bar.count()) await openTable(page, app, bar.first())
  }
  // Each click scrolls the bar into view, which lands differently per app: show the bottom in both.
  await scrollToBottom(page)
}

export const routes: ParityRoute[] = [
  { name: 'book-progress', path: `/item/${BOOK_1}`, actor: 'user' },
  { name: 'book-no-cover', path: `/item/${BOOK_1}`, actor: 'root' },
  // Book Solo is explicit: the guest may not open it (both apps redirect to /), the user may.
  { name: 'book-cover', path: `/item/${BOOK_SOLO}`, actor: 'user' },
  { name: 'book-guest', path: `/item/${BOOK_1}`, actor: 'guest' },
  { name: 'ebook-only', path: `/item/${EBOOK_ONLY}`, actor: 'root' },
  { name: 'podcast', path: `/item/${PODCAST}`, actor: 'root' },
  { name: 'podcast-filter-open', path: `/item/${PODCAST}`, actor: 'root', prepare: (page) => clickText(page, 'Incomplete') },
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
    prepare: async (page, app) => {
      await openTable(page, app, page.getByText('Library Files', { exact: true }).first())
      // Legacy keeps the collapsed Audio Tracks rows in the DOM (hidden): pick the first visible .mp3 row.
      await page.locator('tr:visible', { hasText: '.mp3' }).first().getByRole('button', { name: 'More', exact: true }).click()
      await page.getByRole('menuitem', { name: 'More Info', exact: true }).click()
      // The menu clicks scroll each app differently (legacy stopped short of its max scroll): capture the page behind the modal at max scroll in both.
      await page.getByRole('button', { name: 'Probe Audio File' }).waitFor()
      await scrollToBottom(page)
    }
  }
]
