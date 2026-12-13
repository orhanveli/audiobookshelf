import { defineConfig } from '@playwright/test'

// Smoke flows (legacy server on the contract fixture + this client's build) and the service-worker replacement check.
// The flows share one server whose data they change, so they run one at a time.
export default defineConfig({
  testDir: 'e2e',
  globalSetup: './e2e/global-setup.ts',
  workers: 1,
  fullyParallel: false,
  timeout: 90_000,
  forbidOnly: !!process.env.CI,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: { browserName: 'chromium', viewport: { width: 1440, height: 900 }, locale: 'en-US', timezoneId: 'UTC', trace: 'retain-on-failure' }
})
