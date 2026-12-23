import { Database } from 'bun:sqlite'
import path from 'node:path'
import type { ContractCase, ContractRequest } from '../src/types'

// Fixture: notification-settings (settings row 1) has no Apprise URL and one onPodcastEpisodeDownloaded notification.
const db = new Database(path.resolve(import.meta.dir, '../fixtures/data/config/absdatabase.sqlite'), { readonly: true })
const notification = (JSON.parse(db.query<{ value: string }, []>("SELECT value FROM settings WHERE key = 'notification-settings'").get()!.value) as { notifications: { id: string }[] }).notifications[0]!.id
db.close()

const apprise = (route: 'apprise' | 'apprise-fail'): ContractRequest => ({ method: 'PATCH', path: '/api/notifications', body: { appriseApiUrl: `{{stubOrigin}}/backups-notify/${route}` }, as: 'admin' })
// settings row 0 (server-settings) holds each server's own version, re-saved at startup; row 1's updatedAt is the write time on each server.
const saved = ['/settings/0/value', '/settings/0/updatedAt', '/settings/1/updatedAt']

export const cases: ContractCase[] = [
  // NotificationManager.triggerNotification('onTest'): with no Apprise URL it returns at once, so legacy answers 200.
  { name: 'notifications: fire test event as admin', method: 'GET', path: '/api/notifications/test', as: 'admin' },
  { name: 'notifications: fire test event, fail=1', method: 'GET', path: '/api/notifications/test?fail=1', as: 'admin' },
  // With an Apprise URL: the stub answers 200, so the test send is 200; a failing post is 500.
  { name: 'notifications: test send with Apprise URL', method: 'GET', path: `/api/notifications/${notification}/test`, as: 'admin', setup: [apprise('apprise')], mutates: true },
  { name: 'notifications: test send, Apprise answers 500', method: 'GET', path: `/api/notifications/${notification}/test`, as: 'admin', setup: [apprise('apprise-fail')], mutates: true },
  // The fixture notification turned into an onTest one: the post succeeds and its counters are saved before the 200.
  {
    name: 'notifications: fire test event with Apprise URL',
    method: 'GET',
    path: '/api/notifications/test',
    as: 'admin',
    setup: [apprise('apprise'), { method: 'PATCH', path: `/api/notifications/${notification}`, body: { id: notification, eventName: 'onTest' }, as: 'admin' }],
    mutates: true,
    dbTables: ['settings'],
    // Wall clock: lastFiredAt is Date.now() when each server fired.
    dbMasks: { settings: ['"lastFiredAt":\\d+'] },
    allow: saved
  }
]
