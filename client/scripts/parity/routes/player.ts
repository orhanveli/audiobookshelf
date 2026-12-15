import type { Page } from '@playwright/test'
import type { ParityRoute } from '../types.ts'

// "Book 1" in the contract fixture: two mp3 tracks (direct play in Playwright's Chromium) and two chapters.
const BOOK_ID = '7ae8a326-77b4-473d-910c-7a76794365a2'
const player = '#mediaPlayerContainer'

/**
 * Opens the player from the item page's Play button (legacy `ui-btn` `bg-success`), pauses it and puts it at the start
 * of the track, so both apps show the same position.
 */
async function openPlayer(page: Page) {
  await page.locator('button.bg-success:visible', { hasText: 'Play' }).first().click()
  await page.locator(player).waitFor({ state: 'visible' })
  const pause = page.locator(`${player} button[aria-label="Pause"]`)
  // Playback may fail to start in a headless browser; a paused player is what is compared either way.
  if (
    await pause.waitFor({ timeout: 10_000 }).then(
      () => true,
      () => false
    )
  )
    await pause.click()
  await page.locator(`${player} button[aria-label="Play"]`).waitFor()
  await page.mouse.move(0, 0)
}

/** Both apps share these hooks: the modal root (`.modal`), the speed menu's arrow and the volume slider. */
const modal = '.modal:visible'

/** Opens the player, clicks `selector` and waits until what it opens (`opened`) is shown. */
const click =
  (selector: string, opened = modal) =>
  async (page: Page) => {
    await openPlayer(page)
    await page.locator(selector).click()
    await page.locator(opened).first().waitFor({ state: 'visible' })
  }

export const routes: ParityRoute[] = [
  { name: 'player-open', path: `/item/${BOOK_ID}`, actor: 'user', prepare: openPlayer },
  { name: 'player-chapters', path: `/item/${BOOK_ID}`, actor: 'user', prepare: click(`${player} button[aria-label="View chapters"]`) },
  { name: 'player-sleep-timer', path: `/item/${BOOK_ID}`, actor: 'user', prepare: click(`${player} button[aria-label="Sleep timer"]`) },
  { name: 'player-speed-menu', path: `/item/${BOOK_ID}`, actor: 'user', prepare: click(`${player} span.text-gray-200:has-text("1.0x")`, `${player} .arrow-down`) },
  {
    name: 'player-volume',
    path: `/item/${BOOK_ID}`,
    actor: 'user',
    // The volume control is hidden below `sm`.
    viewports: ['desktop'],
    prepare: async (page) => {
      await openPlayer(page)
      await page.locator(`${player} button[aria-label="Volume"]`).hover()
      await page.locator(`${player} .volumeMenu`).waitFor({ state: 'visible' })
    }
  },
  { name: 'player-bookmarks', path: `/item/${BOOK_ID}`, actor: 'user', prepare: click(`${player} button[aria-label="View bookmarks"]`) },
  { name: 'player-queue', path: `/item/${BOOK_ID}`, actor: 'user', prepare: click(`${player} button[aria-label="View player queue"]`) },
  { name: 'player-settings', path: `/item/${BOOK_ID}`, actor: 'user', prepare: click(`${player} button[aria-label="View player settings"]`) }
]
