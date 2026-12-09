import type { Page } from '@playwright/test'
import type { ParityRoute } from '../types.ts'

// Contract fixture items (contract/fixtures/data). Book 1 has two tracks and two chapters; the podcast has a feed URL.
const BOOK_1 = '7ae8a326-77b4-473d-910c-7a76794365a2'
const PODCAST = '24f6941e-d8ee-47ac-8d26-e329fb6e1e7c'

/**
 * Opens the edit modal from the item page's Edit button (Task 5's page in the new app), then a tab. The modal is the
 * only `[role="tablist"]` on the page in both apps.
 */
const openTab =
  (tab: string, then?: (page: Page) => Promise<void>) =>
  async (page: Page): Promise<void> => {
    await page.getByRole('button', { name: 'Edit', exact: true }).first().click()
    const tabs = page.locator('[role="tablist"]')
    await tabs.waitFor()
    if (tab !== 'Details') await tabs.getByRole('tab', { name: tab, exact: true }).click()
    await page.waitForTimeout(500)
    if (then) await then(page)
    await page.mouse.move(0, 0)
  }

/** The Match tab searches on open; wait until the request settles (results or the empty message). */
async function matchResults(page: Page) {
  await page.waitForLoadState('networkidle')
  await page.waitForTimeout(500)
}

/** Series chip input: its add button opens the inner modal. */
async function seriesInnerModal(page: Page) {
  await page.getByRole('button', { name: 'Add', exact: true }).first().click()
  await page.waitForTimeout(400)
}

export const routes: ParityRoute[] = [
  { name: 'book-details', path: `/item/${BOOK_1}`, actor: 'root', prepare: openTab('Details') },
  { name: 'book-series-inner-modal', path: `/item/${BOOK_1}`, actor: 'root', prepare: openTab('Details', seriesInnerModal) },
  { name: 'book-cover', path: `/item/${BOOK_1}`, actor: 'root', prepare: openTab('Cover') },
  { name: 'book-chapters', path: `/item/${BOOK_1}`, actor: 'root', prepare: openTab('Chapters') },
  { name: 'book-files', path: `/item/${BOOK_1}`, actor: 'root', prepare: openTab('Files') },
  { name: 'book-match', path: `/item/${BOOK_1}`, actor: 'root', prepare: openTab('Match', matchResults) },
  { name: 'book-tools', path: `/item/${BOOK_1}`, actor: 'root', prepare: openTab('Tools') },
  { name: 'podcast-details', path: `/item/${PODCAST}`, actor: 'root', prepare: openTab('Details') },
  { name: 'podcast-episodes', path: `/item/${PODCAST}`, actor: 'root', prepare: openTab('Episodes') },
  { name: 'podcast-schedule', path: `/item/${PODCAST}`, actor: 'root', prepare: openTab('Schedule') },
  { name: 'podcast-match', path: `/item/${PODCAST}`, actor: 'root', prepare: openTab('Match', matchResults) }
]
