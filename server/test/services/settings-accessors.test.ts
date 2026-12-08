import { expect, test } from 'bun:test'
import { makeApp, useTempDir } from '../auth/helpers'
import type { EmailSettings, NotificationSettings } from '../../src/db/json-types'

useTempDir()

// Legacy objects/settings/EmailSettings.js and NotificationSettings.js (+ objects/Notification.js) toJSON() key order.
const EMAIL_KEYS = ['id', 'host', 'port', 'secure', 'rejectUnauthorized', 'user', 'pass', 'testAddress', 'fromAddress', 'ereaderDevices']
const NOTIFICATION_SETTINGS_KEYS = ['id', 'appriseType', 'appriseApiUrl', 'notifications', 'maxFailedAttempts', 'maxNotificationQueue', 'notificationDelay']
const NOTIFICATION_KEYS = ['id', 'libraryId', 'eventName', 'urls', 'titleTemplate', 'bodyTemplate', 'enabled', 'type', 'lastFiredAt', 'lastAttemptFailed', 'numConsecutiveFailedAttempts', 'numTimesFired', 'createdAt']

const reversed = <T extends object>(o: T): T => Object.fromEntries(Object.entries(o).reverse()) as T
const storedValue = (sqlite: import('bun:sqlite').Database, key: string) => JSON.parse(sqlite.query<{ value: string }, [string]>('SELECT value FROM settings WHERE key = ?').get(key)!.value)

test('saveEmailSettings then getEmailSettings round-trips, stored in legacy key order', async () => {
  const { deps } = await makeApp()
  const value: EmailSettings = {
    id: 'email-settings',
    host: 'smtp.example.com',
    port: 587,
    secure: false,
    rejectUnauthorized: true,
    user: 'mailer',
    pass: 'secret',
    testAddress: 'test@example.com',
    fromAddress: 'abs@example.com',
    ereaderDevices: [{ name: 'Kindle', email: 'k@example.com', availabilityOption: 'specificUsers', users: ['u1'] }]
  }
  // Keys arrive in any order (a PATCH body); the row is written in toJSON order.
  await deps.settings.saveEmailSettings(reversed(value))
  expect(await deps.settings.getEmailSettings()).toEqual(value)
  expect(Object.keys(storedValue(deps.sqlite, 'email-settings'))).toEqual(EMAIL_KEYS)
})

test('getNotificationSettings reads the fixture row; saveNotificationSettings round-trips in legacy key order', async () => {
  const { deps } = await makeApp()
  const fixture = await deps.settings.getNotificationSettings()
  expect(fixture).toEqual(storedValue(deps.sqlite, 'notification-settings'))
  expect(Object.keys(fixture!)).toEqual(NOTIFICATION_SETTINGS_KEYS)

  const value: NotificationSettings = { ...fixture!, appriseApiUrl: 'http://apprise.lan/notify', notifications: fixture!.notifications.map((n) => ({ ...n, numTimesFired: 3 })) }
  await deps.settings.saveNotificationSettings(reversed({ ...value, notifications: value.notifications.map(reversed) }))
  expect(await deps.settings.getNotificationSettings()).toEqual(value)
  const stored = storedValue(deps.sqlite, 'notification-settings')
  expect(Object.keys(stored)).toEqual(NOTIFICATION_SETTINGS_KEYS)
  expect(Object.keys(stored.notifications[0])).toEqual(NOTIFICATION_KEYS)
})

test('getNotificationSettings is null when the row was never saved', async () => {
  const { deps } = await makeApp({ fixture: false })
  expect(await deps.settings.getNotificationSettings()).toBeNull()
})

test('the getters fill what an older row lacks, as legacy construct() does', async () => {
  const { deps } = await makeApp()
  deps.sqlite.run(`UPDATE settings SET value = '{"id":"email-settings","host":"h","port":25,"secure":1}' WHERE key = 'email-settings'`)
  deps.sqlite.run(`UPDATE settings SET value = '{"id":"notification-settings","appriseType":"api","notifications":[{"id":"n1","eventName":"onTest","enabled":1}]}' WHERE key = 'notification-settings'`)
  expect(await deps.settings.getEmailSettings()).toEqual({ id: 'email-settings', host: 'h', port: 25, secure: true, rejectUnauthorized: true, user: undefined, pass: undefined, testAddress: undefined, fromAddress: undefined, ereaderDevices: [] } as never)
  const n = await deps.settings.getNotificationSettings()
  expect(n).toEqual({
    id: 'notification-settings',
    appriseType: 'api',
    appriseApiUrl: null,
    notifications: [{ id: 'n1', libraryId: null, eventName: 'onTest', urls: [], titleTemplate: '', bodyTemplate: '', enabled: true, type: 'info', lastFiredAt: null, lastAttemptFailed: false, numConsecutiveFailedAttempts: 0, numTimesFired: 0, createdAt: undefined }],
    maxFailedAttempts: 5,
    maxNotificationQueue: 20,
    notificationDelay: 1000
  } as never)
})
