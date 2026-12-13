// Plan 3 (NotificationPort, EmailPort, BackupPort, MediaToolsPort): admin cases whose answer comes from a legacy manager. Never loaded; Plan 3 moves them
// into contract/cases/ once the ports exist (the no-op ports reject with PortNotReadyError: the 500 page).
import { Database } from 'bun:sqlite'
import path from 'node:path'
import type { ContractCase } from '../../../src/types'

const db = new Database(path.resolve(import.meta.dir, '../../../fixtures/data/config/absdatabase.sqlite'), { readonly: true })
const notification = (JSON.parse(db.query<{ value: string }, []>("SELECT value FROM settings WHERE key = 'notification-settings'").get()!.value) as { notifications: { id: string }[] }).notifications[0]!.id
const itemIdOf = (title: string) => db.query<{ id: string }, [string]>('SELECT li.id FROM libraryItems li JOIN books b ON b.id = li.mediaId WHERE b.title = ?').get(title)!.id
const [ebookOnly, bookSolo, book1] = [itemIdOf('Ebook Only'), itemIdOf('Book Solo'), itemIdOf('Book 1')]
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
  { name: 'emails: send ebook as admin', method: 'POST', path: '/api/emails/send-ebook-to-device', body: { libraryItemId: ebookOnly, deviceName: 'Kindle' }, as: 'admin' },

  // BackupManager. The backup id is the creation minute (`YYYY-MM-DDTHHmm`): Plan 3 takes it from the setup response
  // (contract placeholders from a setup response, P2-R43) and masks the dates and sizes.
  { name: 'backups: create as admin', method: 'POST', path: '/api/backups', as: 'admin', mutates: true },
  { name: 'backups: download as admin', method: 'GET', path: '/api/backups/<id from setup>/download', as: 'admin', setup: [{ method: 'POST', path: '/api/backups', as: 'admin' }] },
  { name: 'backups: apply as admin', method: 'GET', path: '/api/backups/<id from setup>/apply', as: 'admin', mutates: true, setup: [{ method: 'POST', path: '/api/backups', as: 'admin' }] },
  { name: 'backups: delete as admin', method: 'DELETE', path: '/api/backups/<id from setup>', as: 'admin', setup: [{ method: 'POST', path: '/api/backups', as: 'admin' }] },
  // uploadBackup: the extension check (500 text), then the zip check (400 text).
  { name: 'backups: upload a .zip', method: 'POST', path: '/api/backups/upload', multipart: { files: [{ field: 'file', filename: 'x.zip', content: 'zip' }] }, as: 'admin' },
  // Traversal guard (`sanitizeFilename`, BackupManager.js:110): the upload must land in the backup folder as `....x.audiobookshelf`,
  // not two levels up; the `{ backups }` answer shows its `fullPath`. Plan 3: send a valid backup zip (a non-zip is removed either
  // way, so this text body cannot tell the two apart) and mask the dates.
  { name: 'backups: upload with a traversal name', method: 'POST', path: '/api/backups/upload', multipart: { files: [{ field: 'file', filename: '../../x.audiobookshelf', content: '<a valid backup zip>' }] }, as: 'admin', mutates: true },
  { name: 'backups: upload a file that is not a zip', method: 'POST', path: '/api/backups/upload', multipart: { files: [{ field: 'file', filename: 'x.audiobookshelf', content: 'not a zip' }] }, as: 'admin' },
  // updatePath: the folder is made, the setting saved, then BackupManager.reload().
  { name: 'backups: path change', method: 'PATCH', path: '/api/backups/path', body: { path: '{{media}}/backups-moved' }, as: 'admin', mutates: true, dbTables: ['settings'] },

  // AbMergeManager / AudioMetadataManager: real ffmpeg work on the media copy.
  { name: 'tools: encode as admin', method: 'POST', path: `/api/tools/item/${bookSolo}/encode-m4b`, as: 'admin', mutates: true },
  { name: 'tools: cancel a running encode', method: 'DELETE', path: `/api/tools/item/${bookSolo}/encode-m4b`, as: 'admin', mutates: true, setup: [{ method: 'POST', path: `/api/tools/item/${bookSolo}/encode-m4b`, as: 'admin' }] },
  { name: 'tools: embed as admin', method: 'POST', path: `/api/tools/item/${book1}/embed-metadata?forceEmbedChapters=1`, as: 'admin', mutates: true },
  { name: 'tools: batch embed as admin', method: 'POST', path: '/api/tools/batch/embed-metadata?backup=1', body: { libraryItemIds: [book1, bookSolo] }, as: 'admin', mutates: true }
]
