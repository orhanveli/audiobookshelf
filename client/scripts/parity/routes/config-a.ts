import type { Page } from '@playwright/test'
import type { ParityRoute } from '../types.ts'

/** Opens the first library's edit modal (desktop: row menu; mobile: the action list) and then the named tab. */
async function openLibraryEdit(page: Page, tab?: string): Promise<void> {
  const row = page.locator('.item').first()
  await row
    .locator('span.material-symbols:visible', { hasText: /more_vert|/ })
    .first()
    .click()
  await page.getByText('Edit', { exact: true }).locator('visible=true').first().click()
  const tabButton = page.locator('.tab:visible', { hasText: new RegExp(`^${tab ?? 'Details'}$`) }).first()
  await tabButton.waitFor()
  if (tab) await tabButton.click()
}

const openUserRow = (name: string) => async (page: Page) => {
  await page.getByText(name, { exact: true }).first().click()
  await page.waitForURL(/\/config\/users\/[^/]+$/)
}

export const routes: ParityRoute[] = [
  { name: 'config-index', path: '/config', actor: 'root' },
  { name: 'config-libraries', path: '/config/libraries', actor: 'root' },
  { name: 'config-sessions', path: '/config/sessions', actor: 'root' },
  { name: 'config-users', path: '/config/users', actor: 'root' },
  { name: 'config-users-admin', path: '/config/users', actor: 'admin' },
  { name: 'config-user-detail', path: '/config/users', actor: 'root', prepare: openUserRow('user') },
  {
    name: 'config-user-sessions',
    path: '/config/users',
    actor: 'root',
    prepare: async (page) => {
      await openUserRow('user')(page)
      await page
        .getByRole('link', { name: /view all/i })
        .or(page.getByText('View All', { exact: true }))
        .first()
        .click()
      await page.waitForURL(/\/sessions$/)
    }
  },
  { name: 'config-api-keys', path: '/config/api-keys', actor: 'root' },
  { name: 'library-modal-new', path: '/config/libraries', actor: 'root', prepare: async (page) => void (await page.getByText('Add Library', { exact: true }).first().click()) },
  { name: 'library-modal-details', path: '/config/libraries', actor: 'root', prepare: (page) => openLibraryEdit(page) },
  {
    name: 'library-modal-browse',
    path: '/config/libraries',
    actor: 'root',
    prepare: async (page) => {
      await openLibraryEdit(page)
      await page.getByText('Browse for Folder', { exact: true }).locator('visible=true').first().click()
      await page.locator('.folder-container').first().waitFor()
    }
  },
  { name: 'library-modal-settings', path: '/config/libraries', actor: 'root', prepare: (page) => openLibraryEdit(page, 'Settings') },
  { name: 'library-modal-scanner', path: '/config/libraries', actor: 'root', prepare: (page) => openLibraryEdit(page, 'Scanner') },
  { name: 'library-modal-schedule', path: '/config/libraries', actor: 'root', prepare: (page) => openLibraryEdit(page, 'Schedule') },
  { name: 'library-modal-tools', path: '/config/libraries', actor: 'root', prepare: (page) => openLibraryEdit(page, 'Tools') },
  { name: 'account-modal-new', path: '/config/users', actor: 'root', prepare: async (page) => void (await page.getByText('Add User', { exact: true }).first().click()) },
  { name: 'account-modal-edit', path: '/config/users', actor: 'root', prepare: async (page) => void (await page.getByRole('button', { name: 'Edit user user', exact: true }).click()) },
  {
    name: 'api-key-created-modal',
    path: '/config/api-keys',
    actor: 'root',
    prepare: async (page) => {
      await page.getByText('Add API Key', { exact: true }).first().click()
      await page.getByLabel('Name', { exact: true }).locator('visible=true').fill('parity key')
      await page.getByText('Select user', { exact: true }).first().click()
      await page.getByText('user', { exact: true }).last().click()
      await page.getByRole('button', { name: 'Submit' }).click()
      // The secret is random per key, so the two apps differ on that one line only.
      await page.getByRole('button', { name: 'Close' }).locator('visible=true').first().waitFor()
    }
  },
  {
    name: 'listening-session-modal',
    path: '/config/sessions',
    actor: 'root',
    prepare: async (page) => {
      await page.locator('table.userSessionsTable tr').nth(1).locator('td:visible').first().click()
      await page.getByText('Session ', { exact: false }).first().waitFor()
    }
  },
  // A non-admin visiting /config lands on their stats page, as in legacy.
  { name: 'config-non-admin', path: '/config', actor: 'user' }
]
