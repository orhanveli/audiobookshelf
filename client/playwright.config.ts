import { defineConfig } from '@playwright/test'
import { LOCAL_ONLY_ARGS } from './scripts/parity/types.ts'

// Smoke flows (this client on the server E2E_SERVER names, `next` or `legacy`, with the contract fixture) and the service-worker replacement check.
// The flows share one server whose data they change, so they run one at a time.
export default defineConfig({
  testDir: 'e2e',
  globalSetup: './e2e/global-setup.ts',
  workers: 1,
  fullyParallel: false,
  timeout: 90_000,
  forbidOnly: !!process.env.CI,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: { browserName: 'chromium', launchOptions: { args: LOCAL_ONLY_ARGS }, viewport: { width: 1440, height: 900 }, locale: 'en-US', timezoneId: 'UTC', trace: 'retain-on-failure' }
})
