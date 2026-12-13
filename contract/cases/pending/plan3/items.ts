// Never loaded (`cases/pending/` is not discovered). Plan 3: these success paths need the scanner (`LibraryScanPort.scanLibraryItem`)
// or the ffmpeg tools (`MediaToolsPort.ffprobe` / `metadataObject`); the no-op ports answer the 500 page (awaited) or nothing
// (batch scan, which answers 200 before it scans). Their permission and 4xx cases are live in `cases/items-write.ts`.
// Move them into `cases/items-write.ts` when Plan 3 implements the ports.
import { Database } from 'bun:sqlite'
import path from 'node:path'
import type { ContractCase } from '../../../src/types'

const db = new Database(path.resolve(import.meta.dir, '../../../fixtures/data/config/absdatabase.sqlite'), { readonly: true })
const itemId = (title: string) => db.query<{ id: string }, [string]>('SELECT id FROM libraryItems WHERE title = ?').get(title)!.id
const solo = itemId('Book Solo')
const book1 = itemId('Book 1')
const soloAudio = db.query<{ ino: string }, [string]>("SELECT json_extract(f.value, '$.ino') AS ino FROM libraryItems li, json_each(li.libraryFiles) f WHERE li.id = ? AND json_extract(f.value, '$.metadata.filename') = 'book.m4b'").get(solo)!.ino
db.close()

export const itemsPlan3Pending: ContractCase[] = [
  { name: 'items: scan Book Solo as admin', method: 'POST', path: `/api/items/${solo}/scan`, as: 'admin', mutates: true, dbTables: ['libraryItems', 'books'] },
  { name: 'items: batch scan as admin', method: 'POST', path: '/api/items/batch/scan', as: 'admin', body: { libraryItemIds: [solo, book1] }, mutates: true, dbTables: ['libraryItems', 'books'] },
  { name: 'items: ffprobe the Book Solo m4b as admin', method: 'GET', path: `/api/items/${solo}/ffprobe/${soloAudio}`, as: 'admin' },
  { name: 'items: metadata object of Book Solo as admin', method: 'GET', path: `/api/items/${solo}/metadata-object`, as: 'admin' }
]
