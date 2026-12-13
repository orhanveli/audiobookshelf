import type { Page } from '@playwright/test'
import type { ParityRoute } from '../types.ts'

// Contract fixture books: "Book 1" (two mp3 tracks, two chapters), "Ebook Only" (no audio, no chapters).
const BOOK_ID = '7ae8a326-77b4-473d-910c-7a76794365a2'
const EBOOK_ONLY_ID = '5bab53d8-f202-4a23-b4b8-c8c598d90075'

/** Opens the chapter lookup modal (legacy `ui-btn` "Lookup"). */
async function openLookup(page: Page) {
  await page.getByRole('button', { name: 'Lookup', exact: true }).first().click()
  await page.getByText('Find Chapters').locator('visible=true').first().waitFor()
  // Both modals zoom their content box in from scale(0): wait until it is at full size and no longer animating.
  await page.waitForFunction(() => {
    const content = [...document.querySelectorAll<HTMLElement>('[role="dialog"] [tabindex="0"]')].find((el) => el.offsetParent !== null)
    if (!content) return false
    const transform = getComputedStyle(content).transform
    return (transform === 'none' || transform === 'matrix(1, 0, 0, 1, 0, 0)') && content.getAnimations().length === 0
  })
}

export const routes: ParityRoute[] = [
  { name: 'chapters-filled', path: `/audiobook/${BOOK_ID}/chapters`, actor: 'root' },
  { name: 'chapters-empty', path: `/audiobook/${EBOOK_ONLY_ID}/chapters`, actor: 'root' },
  { name: 'chapters-lookup', path: `/audiobook/${BOOK_ID}/chapters`, actor: 'root', prepare: openLookup },
  { name: 'edit-tracks', path: `/audiobook/${BOOK_ID}/edit`, actor: 'root' },
  { name: 'manage-embed', path: `/audiobook/${BOOK_ID}/manage`, actor: 'root' },
  { name: 'manage-m4b', path: `/audiobook/${BOOK_ID}/manage?tool=m4b`, actor: 'root' },
  // Without a login both apps go to /login with this page as `redirect`.
  { name: 'chapters-anon', path: `/audiobook/${BOOK_ID}/chapters`, actor: 'anon', viewports: ['desktop'] }
]
