import { Database } from 'bun:sqlite'
import path from 'node:path'
import type { Actor, ContractCase } from '../src/types'

// Fixture: notification-settings (settings row 1) has no Apprise URL and one notification.
const db = new Database(path.resolve(import.meta.dir, '../fixtures/data/config/absdatabase.sqlite'), { readonly: true })
const notification = (JSON.parse(db.query<{ value: string }, []>("SELECT value FROM settings WHERE key = 'notification-settings'").get()!.value) as { notifications: { id: string }[] }).notifications[0]!.id
db.close()

// settings row 0 (server-settings) holds each server's own version, re-saved at startup (see settings.ts); row 1 is
// notification-settings, whose updatedAt is the write time on each server.
const saved = ['/settings/0/value', '/settings/0/updatedAt', '/settings/1/updatedAt']
// notificationData's onTest event carries `v<version>`: 2.38.0 (legacy) vs 2.39.0 (next) by design.
const onTestVersion = '/events/5/testData/version'
const actors: Actor[] = ['root', 'admin', 'user', 'restricted', 'guest', 'tagged', 'apikey', 'anon']
const write = (method: 'POST' | 'PATCH' | 'DELETE', p: string, body?: unknown): Pick<ContractCase, 'method' | 'path' | 'body' | 'as' | 'mutates' | 'dbTables'> => ({
  method,
  path: p,
  body,
  as: 'admin',
  mutates: true,
  dbTables: ['settings']
})

export const cases: ContractCase[] = [
  ...actors.map((as): ContractCase => ({ name: `notifications: get as ${as}`, method: 'GET', path: '/api/notifications', as, allow: [`/data${onTestVersion}`] })),
  { name: 'notifications: notificationdata as admin', method: 'GET', path: '/api/notificationdata', as: 'admin', allow: [onTestVersion] },
  ...actors.filter((as) => as !== 'admin').map((as): ContractCase => ({ name: `notifications: notificationdata as ${as}`, method: 'GET', path: '/api/notificationdata', as, allow: [onTestVersion] })),

  // PATCH /notifications: always 200.
  { name: 'notifications: patch settings', ...write('PATCH', '/api/notifications', { appriseApiUrl: 'http://127.0.0.1:1/apprise', maxFailedAttempts: '7', maxNotificationQueue: 'x' }), allow: saved },
  // `{}`: appriseApiUrl undefined !== null, so legacy saves (the same values).
  { name: 'notifications: patch empty body', ...write('PATCH', '/api/notifications', {}), allow: saved },
  { name: 'notifications: patch as user (403)', method: 'PATCH', path: '/api/notifications', body: { appriseApiUrl: 'http://x' }, as: 'user' },

  // POST /notifications: the new entry's id (uuid) and createdAt (Date.now()) differ, and so does the saved row; what is
  // saved is pinned in server/test/admin/notifications.test.ts.
  {
    name: 'notifications: create',
    ...write('POST', '/api/notifications', { eventName: 'onTest', urls: ['http://127.0.0.1:1/notify'], titleTemplate: 'T', bodyTemplate: 'B', enabled: true, type: 'warning', libraryId: '' }),
    allow: [...saved, '/settings/1/value', '/notifications/1/id', '/notifications/1/createdAt']
  },
  // Legacy does not check the event name: an unknown one is stored.
  { name: 'notifications: create unknown event', ...write('POST', '/api/notifications', { eventName: 'onNope', urls: ['x'] }), allow: [...saved, '/settings/1/value', '/notifications/1/id', '/notifications/1/createdAt'] },
  // No eventName or no urls: nothing is created or saved; the settings are answered.
  { name: 'notifications: create without eventName', ...write('POST', '/api/notifications', { urls: ['x'] }), allow: saved },
  { name: 'notifications: create with empty urls', ...write('POST', '/api/notifications', { eventName: 'onTest', urls: [] }), allow: saved },
  { name: 'notifications: create as user (403)', method: 'POST', path: '/api/notifications', body: { eventName: 'onTest', urls: ['x'] }, as: 'user' },

  // PATCH /notifications/:id: the notification is found by the body's id (legacy), the param only has to exist.
  { name: 'notifications: update', ...write('PATCH', `/api/notifications/${notification}`, { id: notification, enabled: false, urls: ['http://127.0.0.1:2/n'], titleTemplate: 'New' }), allow: saved },
  { name: 'notifications: update without body id', ...write('PATCH', `/api/notifications/${notification}`, { enabled: false }), allow: saved },
  { name: 'notifications: update unknown (404)', method: 'PATCH', path: '/api/notifications/nope', body: { id: 'nope' }, as: 'admin' },
  { name: 'notifications: update as user (403)', method: 'PATCH', path: `/api/notifications/${notification}`, body: { id: notification }, as: 'user' },
  // Express decodes the param before the middleware: its 400 page, not the 403.
  { name: 'notifications: update with a malformed escape as user (400)', method: 'PATCH', path: '/api/notifications/%E0', body: { id: 'x' }, as: 'user' },

  { name: 'notifications: delete', ...write('DELETE', `/api/notifications/${notification}`), allow: saved },
  { name: 'notifications: delete unknown (404)', method: 'DELETE', path: '/api/notifications/nope', as: 'admin' },
  { name: 'notifications: delete as user (403)', method: 'DELETE', path: `/api/notifications/${notification}`, as: 'user' },

  // GET /notifications/:id/test: the fixture has no Apprise URL.
  { name: 'notifications: test send without Apprise URL (400)', method: 'GET', path: `/api/notifications/${notification}/test`, as: 'admin' },
  { name: 'notifications: test send unknown (404)', method: 'GET', path: '/api/notifications/nope/test', as: 'admin' },
  { name: 'notifications: test send as user (403)', method: 'GET', path: `/api/notifications/${notification}/test`, as: 'user' },
  { name: 'notifications: fire test event as user (403)', method: 'GET', path: '/api/notifications/test', as: 'user' }
]
