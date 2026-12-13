import { Database } from 'bun:sqlite'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Page } from '@playwright/test'
import type { App, ParityRoute } from '../types.ts'

// Task 14: account, upload, batch edit and the public share page.

// The contract fixture's book library, read at load so a fixture rebuild does not break the routes.
const db = new Database(fileURLToPath(new URL('../../../../contract/fixtures/data/config/absdatabase.sqlite', import.meta.url)), { readonly: true })
const row = db.query("SELECT id FROM libraries WHERE mediaType = 'book' ORDER BY displayOrder LIMIT 1").get() as { id: string } | null
db.close()
if (!row) throw new Error('parity account: the fixture has no book library')
const BOOKSHELF = `/library/${row.id}/bookshelf`

/**
 * Logs in again with an authorize answer that lets the user create e-reader devices and holds one of their own (the fixture
 * `user` has neither), then comes back to the current page. Both apps read the user and devices from that answer.
 */
async function withEreaderDevice(page: Page): Promise<void> {
  await page.route('**/api/authorize', async (route) => {
    const response = await route.fetch()
    const json = (await response.json()) as { user: { id: string; permissions: Record<string, unknown> }; ereaderDevices: unknown[] }
    json.user.permissions.createEreader = true
    json.ereaderDevices = [{ name: 'Kindle', email: 'kindle@example.com', availabilityOption: 'specificUsers', users: [json.user.id] }]
    await route.fulfill({ response, json })
  })
  const url = new URL(page.url())
  const basePath = url.pathname.slice(0, url.pathname.indexOf('/account'))
  await page.goto(`${url.origin}${basePath}/login?redirect=${encodeURIComponent('/account')}`)
  await page.waitForURL((u) => u.pathname.endsWith('/account'), { timeout: 15_000 })
  await page.getByText('Kindle', { exact: true }).first().waitFor()
}

/**
 * A picked folder `Author A/` with two item folders (one with a cover): two upload cards in a book or a podcast library.
 * Made on first use, in a temp dir removed when the run exits.
 */
let uploadDir: string | undefined
function uploadFolder(): string {
  if (uploadDir) return uploadDir
  const root = mkdtempSync(join(tmpdir(), 'parity-upload-'))
  process.on('exit', () => rmSync(root, { recursive: true, force: true }))
  const dir = join(root, 'Author A')
  for (const [item, files] of [
    ['Book One', ['01.mp3', 'cover.jpg']],
    ['Book Two', ['02.mp3']]
  ] as const) {
    mkdirSync(join(dir, item), { recursive: true })
    for (const file of files) writeFileSync(join(dir, item, file), new Uint8Array(1024))
  }
  return (uploadDir = dir)
}

async function stageUpload(page: Page): Promise<void> {
  await page.locator('input[webkitdirectory]').setInputFiles(uploadFolder())
  await page.getByText('2 items', { exact: true }).first().waitFor()
}

async function selectLibrary(page: Page, name: string): Promise<void> {
  // The Library dropdown is the page's first button in both apps (the app bar also shows the library name).
  await page.locator('#page-wrapper button').first().click()
  await page.getByText(name, { exact: true }).locator('visible=true').last().click()
  await page.locator('input[readonly]').first().waitFor()
}

// Legacy marks test hooks with `cy-id`, this client with `data-testid`.
const hook = (app: App, id: string) => (app === 'legacy' ? `[cy-id="${id}"]` : `[data-testid="${id}"]`)

/** Selects the first two bookshelf cards (the batch bar replaces the app bar) and opens batch edit from its edit button. */
async function openBatch(page: Page, app: App): Promise<void> {
  for (const index of [0, 1]) {
    const card = page.locator(`#book-card-${index}`)
    await card.hover()
    await card.locator(hook(app, 'selectedRadioButton')).click()
  }
  await page.locator('button.bg-warning', { hasText: 'edit' }).first().click()
  await page.waitForURL(/\/batch$/)
  await page.locator('form').nth(1).waitFor()
  await page.mouse.move(1, 1)
}

export const routes: ParityRoute[] = [
  { name: 'account', path: '/account', actor: 'user' },
  { name: 'account-root', path: '/account', actor: 'root' },
  { name: 'account-ereader', path: '/account', actor: 'user', prepare: withEreaderDevice },
  {
    name: 'account-ereader-modal',
    path: '/account',
    actor: 'user',
    prepare: async (page) => {
      await withEreaderDevice(page)
      await page.getByText('Add Device', { exact: true }).first().click()
      await page.getByText('Create Device', { exact: true }).first().waitFor()
    }
  },
  { name: 'upload', path: '/upload', actor: 'root' },
  { name: 'upload-book-staged', path: '/upload', actor: 'root', prepare: stageUpload },
  {
    name: 'upload-podcast-staged',
    path: '/upload',
    actor: 'root',
    prepare: async (page) => {
      await selectLibrary(page, 'Podcasts')
      await stageUpload(page)
    }
  },
  { name: 'batch', path: BOOKSHELF, actor: 'root', viewports: ['desktop'], prepare: openBatch },
  {
    name: 'batch-map-details',
    path: BOOKSHELF,
    actor: 'root',
    viewports: ['desktop'],
    prepare: async (page, app) => {
      await openBatch(page, app)
      await page.getByText('Map details', { exact: true }).first().click()
      await page.getByText('Populate from existing', { exact: true }).first().waitFor()
    }
  },
  { name: 'share', path: '/share/fixture-share', actor: 'anon' }
]
