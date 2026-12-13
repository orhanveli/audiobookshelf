// Plan 3 (NotificationPort, EmailPort): admin cases whose answer comes from a legacy manager. Never loaded; Plan 3 moves them
// into contract/cases/ once the ports exist (the no-op ports reject with PortNotReadyError: the 500 page).
import { Database } from 'bun:sqlite'
import path from 'node:path'
import type { ContractCase } from '../../../src/types'

const db = new Database(path.resolve(import.meta.dir, '../../../fixtures/data/config/absdatabase.sqlite'), { readonly: true })
const notification = (JSON.parse(db.query<{ value: string }, []>("SELECT value FROM settings WHERE key = 'notification-settings'").get()!.value) as { notifications: { id: string }[] }).notifications[0]!.id
const ebookOnly = db.query<{ id: string }, []>("SELECT li.id FROM libraryItems li JOIN books b ON b.id = li.mediaId WHERE b.title = 'Ebook Only'").get()!.id
db.close()

const apprise = { method: 'PATCH' as const, path: '/api/notifications', body: { appriseApiUrl: '{{stubOrigin}}/notify' }, as: 'admin' as const }

export const cases: ContractCase[] = [
  // NotificationManager.triggerNotification('onTest'): with no Apprise URL it returns at once, so legacy answers 200.
  { name: 'notifications: fire test event as admin', method: 'GET', path: '/api/notifications/test', as: 'admin' },
  { name: 'notifications: fire test event, fail=1', method: 'GET', path: '/api/notifications/test?fail=1', as: 'admin' },
  // With an Apprise URL: the stub answers, 200; a failing post is 500.
  { name: 'notifications: test send with Apprise URL', method: 'GET', path: `/api/notifications/${notification}/test`, as: 'admin', setup: [apprise] },
  // EmailManager: no SMTP host is configured, so transporter.verify fails: legacy's 400 text.
  { name: 'emails: test as admin', method: 'POST', path: '/api/emails/test', as: 'admin' },
  { name: 'emails: send ebook as admin', method: 'POST', path: '/api/emails/send-ebook-to-device', body: { libraryItemId: ebookOnly, deviceName: 'Kindle' }, as: 'admin' }
]
