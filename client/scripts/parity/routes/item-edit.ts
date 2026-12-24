import type { Page } from '@playwright/test'
import type { ParityRoute } from '../types.ts'

// Contract fixture items (contract/fixtures/data). Book 1 has two tracks and two chapters; the podcast has a feed URL.
const BOOK_1 = '7ae8a326-77b4-473d-910c-7a76794365a2'
const PODCAST = '24f6941e-d8ee-47ac-8d26-e329fb6e1e7c'

/**
 * Opens the edit modal from the item page's toolbar Edit button (Task 5's page in the new app), then a tab. The modal is the
 * only `[role="tablist"]` on the page in both apps.
 */
const openTab =
  (tab: string, then?: (page: Page) => Promise<void>) =>
  async (page: Page): Promise<void> => {
    // The toolbar's edit icon button (glyph U+E3C9); the cover's own Edit button opens the Cover tab instead.
    await page.getByRole('button', { name: 'Edit', exact: true }).filter({ hasText: '\ue3c9' }).first().click()
    const tabs = page.locator('[role="tablist"]')
    await tabs.waitFor()
    if (tab !== 'Details') await tabs.getByRole('tab', { name: tab, exact: true }).click()
    await page.locator('[role="tabpanel"]').waitFor() // the runner then waits for a quiet network (the tab's own fetches)
    if (then) await then(page)
    await page.mouse.move(0, 0)
  }

/** The Match tab searches on open: wait for that answer (the results or the empty message render from it). */
const openMatch =
  (then?: (page: Page) => Promise<void>) =>
  async (page: Page): Promise<void> => {
    const searched = page.waitForResponse((r) => /\/api\/search\/(books|podcast)\?/.test(r.url()), { timeout: 25_000 })
    await openTab('Match', async (p) => {
      await searched
      if (then) await then(p)
    })(page)
  }

// A fixed provider answer (the live providers are not reachable in a test run), served to both apps by the browser.
const MATCH_RESULTS = [
  {
    title: 'Book 1',
    subtitle: 'A Subtitle',
    author: 'Author One, Author Two',
    narrator: 'Narrator Two',
    publisher: 'Pub House',
    publishedYear: '2001',
    description: '<p>First match.</p>',
    descriptionPlain: 'First match.',
    series: [{ series: 'Series A', sequence: '1' }],
    genres: ['Fiction', 'Drama'],
    tags: 'adult',
    language: 'English',
    isbn: '9780000000001',
    asin: 'B000000001',
    duration: 1,
    matchConfidence: 0.97,
    explicit: false,
    abridged: false
  },
  { title: 'Book 1 (Other Edition)', author: 'Author One', publishedYear: '2010', descriptionPlain: 'Second match.', duration: 125, matchConfidence: 0.6 }
]

async function stubSearch(page: Page, results: unknown[] = MATCH_RESULTS) {
  await page.route(/\/api\/search\/(books|podcast)\?/, (route) => route.fulfill({ json: results }))
}

/** The Match tab without results. The answer is fixed too: the legacy server would ask the real provider. */
async function emptyMatch(page: Page) {
  await stubSearch(page, [])
  await openMatch()(page)
}

/** Series chip input: its add button opens the inner modal. */
async function seriesInnerModal(page: Page) {
  await page.getByRole('button', { name: 'Add', exact: true }).first().click()
  // Every legacy modal is a hidden `role="dialog"` in the DOM: the shown one with the series name field (the innermost, last).
  await page.locator('[role="dialog"][aria-modal="true"]:visible', { hasText: 'Series Name' }).last().waitFor()
}

export const routes: ParityRoute[] = [
  { name: 'book-details', path: `/item/${BOOK_1}`, actor: 'root', prepare: openTab('Details') },
  { name: 'book-series-inner-modal', path: `/item/${BOOK_1}`, actor: 'root', prepare: openTab('Details', seriesInnerModal) },
  { name: 'book-cover', path: `/item/${BOOK_1}`, actor: 'root', prepare: openTab('Cover') },
  { name: 'book-chapters', path: `/item/${BOOK_1}`, actor: 'root', prepare: openTab('Chapters') },
  { name: 'book-files', path: `/item/${BOOK_1}`, actor: 'root', prepare: openTab('Files') },
  { name: 'book-match', path: `/item/${BOOK_1}`, actor: 'root', prepare: emptyMatch },
  {
    name: 'book-match-results',
    path: `/item/${BOOK_1}`,
    actor: 'root',
    prepare: async (page) => {
      await stubSearch(page)
      await openMatch()(page)
    }
  },
  {
    name: 'book-match-selected',
    path: `/item/${BOOK_1}`,
    actor: 'root',
    prepare: async (page) => {
      await stubSearch(page)
      await openMatch(async (p) => {
        await p.getByText('Book 1 (Other Edition)', { exact: true }).waitFor()
        await p
          .locator('h1', { hasText: /^Book 1$/ })
          .last()
          .click()
        await p.getByText('Update Details', { exact: true }).waitFor()
      })(page)
    }
  },
  { name: 'book-tools', path: `/item/${BOOK_1}`, actor: 'root', prepare: openTab('Tools') },
  { name: 'podcast-details', path: `/item/${PODCAST}`, actor: 'root', prepare: openTab('Details') },
  { name: 'podcast-episodes', path: `/item/${PODCAST}`, actor: 'root', prepare: openTab('Episodes') },
  { name: 'podcast-schedule', path: `/item/${PODCAST}`, actor: 'root', prepare: openTab('Schedule') },
  { name: 'podcast-match', path: `/item/${PODCAST}`, actor: 'root', prepare: emptyMatch }
]
