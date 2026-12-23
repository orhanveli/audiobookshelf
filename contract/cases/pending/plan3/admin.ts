// Plan 3 (BackupPort, MediaToolsPort): admin cases whose answer comes from a legacy manager. Never loaded; Plan 3 moves them
// into contract/cases/ once the ports exist (the no-op ports reject with PortNotReadyError: the 500 page).
import { Database } from 'bun:sqlite'
import path from 'node:path'
import type { ContractCase } from '../../../src/types'

const db = new Database(path.resolve(import.meta.dir, '../../../fixtures/data/config/absdatabase.sqlite'), { readonly: true })
const itemIdOf = (title: string) => db.query<{ id: string }, [string]>('SELECT li.id FROM libraryItems li JOIN books b ON b.id = li.mediaId WHERE b.title = ?').get(title)!.id
const [bookSolo, book1] = [itemIdOf('Book Solo'), itemIdOf('Book 1')]
db.close()

export const cases: ContractCase[] = [
  // BackupManager. The backup id is the creation minute (`YYYY-MM-DDTHHmm`), taken from the setup response (P2-R43).
  { name: 'backups: apply as admin', method: 'GET', path: '/api/backups/{{setup.0.backups.0.id}}/apply', as: 'admin', mutates: true, setup: [{ method: 'POST', path: '/api/backups', as: 'admin' }] },
  // uploadBackup: the extension check (500 text), then the zip check (400 text).
  { name: 'backups: upload a .zip', method: 'POST', path: '/api/backups/upload', multipart: { files: [{ field: 'file', filename: 'x.zip', content: 'zip' }] }, as: 'admin' },
  // Traversal guard (`sanitizeFilename`, BackupManager.js:110): the upload must land in the backup folder as `....x.audiobookshelf`,
  // not two levels up; the `{ backups }` answer shows its `fullPath`. Plan 3: send a valid backup zip (a non-zip is removed either
  // way, so this text body cannot tell the two apart) and mask the dates.
  { name: 'backups: upload with a traversal name', method: 'POST', path: '/api/backups/upload', multipart: { files: [{ field: 'file', filename: '../../x.audiobookshelf', content: '<a valid backup zip>' }] }, as: 'admin', mutates: true },
  { name: 'backups: upload a file that is not a zip', method: 'POST', path: '/api/backups/upload', multipart: { files: [{ field: 'file', filename: 'x.audiobookshelf', content: 'not a zip' }] }, as: 'admin' },

  // AbMergeManager / AudioMetadataManager: real ffmpeg work on the media copy.
  { name: 'tools: encode as admin', method: 'POST', path: `/api/tools/item/${bookSolo}/encode-m4b`, as: 'admin', mutates: true },
  { name: 'tools: cancel a running encode', method: 'DELETE', path: `/api/tools/item/${bookSolo}/encode-m4b`, as: 'admin', mutates: true, setup: [{ method: 'POST', path: `/api/tools/item/${bookSolo}/encode-m4b`, as: 'admin' }] },
  { name: 'tools: embed as admin', method: 'POST', path: `/api/tools/item/${book1}/embed-metadata?forceEmbedChapters=1`, as: 'admin', mutates: true },
  { name: 'tools: batch embed as admin', method: 'POST', path: '/api/tools/batch/embed-metadata?backup=1', body: { libraryItemIds: [book1, bookSolo] }, as: 'admin', mutates: true }
]
