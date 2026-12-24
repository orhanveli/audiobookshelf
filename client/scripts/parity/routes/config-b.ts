import type { Page } from '@playwright/test'
import type { ParityRoute } from '../types.ts'

const clickText = (text: string) => async (page: Page) => void (await page.getByText(text, { exact: true }).locator('visible=true').first().click())

/** The schedule edit button only shows while automatic backups are on; switching them on writes the same setting in both apps. */
async function openBackupSchedule(page: Page): Promise<void> {
  const toggle = page.getByRole('switch').or(page.locator('[role=checkbox]')).first()
  if (!(await page.getByText('schedule', { exact: true }).locator('visible=true').count())) {
    await toggle.click()
    await page.getByText('schedule', { exact: true }).locator('visible=true').first().waitFor()
  }
  await page
    .locator('button:visible', { hasText: /^edit$/ })
    .last()
    .click()
  await page.getByText('Set Backup Schedule', { exact: true }).locator('visible=true').first().waitFor()
}

export const routes: ParityRoute[] = [
  { name: 'config-backups', path: '/config/backups', actor: 'root' },
  { name: 'config-authentication', path: '/config/authentication', actor: 'root' },
  {
    name: 'config-authentication-openid',
    path: '/config/authentication',
    actor: 'root',
    prepare: async (page) => {
      // Third checkbox: OpenID Connect (only shown, never saved).
      await page.locator('#authentication-settings [role=checkbox], #authentication-settings input[type=checkbox]').nth(2).click()
      await page.getByText('Auto-populate', { exact: true }).locator('visible=true').first().waitFor()
    }
  },
  { name: 'config-email', path: '/config/email', actor: 'root' },
  { name: 'config-notifications', path: '/config/notifications', actor: 'root' },
  { name: 'config-rss-feeds', path: '/config/rss-feeds', actor: 'root' },
  {
    name: 'config-log',
    path: '/config/log',
    actor: 'root',
    // The lines are the server's live log (timestamps, request ids): masked, so the screen around them is what is compared.
    prepare: async (page) => void (await page.addStyleTag({ content: '#log-container > * { visibility: hidden !important; }' }))
  },
  { name: 'config-stats', path: '/config/stats', actor: 'root' },
  { name: 'config-stats-user', path: '/config/stats', actor: 'user' },
  {
    name: 'config-stats-year-in-review',
    path: '/config/stats',
    actor: 'user',
    prepare: async (page) => {
      await page.getByText('See Year in Review', { exact: true }).locator('visible=true').first().click()
      await page.locator('img[src^="data:image/png"]').first().waitFor()
      await page.locator('img[src^="data:image/png"]').nth(1).waitFor()
    }
  },
  { name: 'config-item-metadata-utils', path: '/config/item-metadata-utils', actor: 'root' },
  { name: 'config-genres', path: '/config/item-metadata-utils/genres', actor: 'root' },
  { name: 'config-tags', path: '/config/item-metadata-utils/tags', actor: 'root' },
  { name: 'config-custom-metadata-providers', path: '/config/item-metadata-utils/custom-metadata-providers', actor: 'root' },
  { name: 'add-custom-provider-modal', path: '/config/item-metadata-utils/custom-metadata-providers', actor: 'root', prepare: clickText('Add') },
  { name: 'ereader-device-modal', path: '/config/email', actor: 'root', prepare: clickText('Add Device') },
  {
    name: 'notification-edit-modal',
    path: '/config/notifications',
    actor: 'root',
    prepare: async (page) => {
      await page
        .locator('button:visible', { hasText: /^edit$/ })
        .first()
        .click()
      await page.getByText('Update Notification', { exact: true }).locator('visible=true').first().waitFor()
    }
  },
  {
    name: 'notification-create-modal',
    path: '/config/notifications',
    actor: 'root',
    prepare: async (page) =>
      void (await page
        .locator('button:visible', { hasText: /Create/ })
        .first()
        .click())
  },
  {
    name: 'rss-view-modal',
    path: '/config/rss-feeds',
    actor: 'root',
    prepare: async (page) => {
      await page.locator('table tr').nth(1).click()
      await page.getByText('RSS Details', { exact: true }).locator('visible=true').first().waitFor()
    }
  },
  // Last: it may switch automatic backups on (same write in both apps).
  { name: 'backup-schedule-modal', path: '/config/backups', actor: 'root', prepare: openBackupSchedule }
]
