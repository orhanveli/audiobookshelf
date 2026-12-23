// Plan 3 scanner (SC2.1): `LibraryScanPort.scanLibraryItem`. The permission and 4xx cases are in `cases/items-write.ts`; the batch scan
// answers before it scans, so its rows and events are compared in `sockets/scanner.ts`.
import { Database } from 'bun:sqlite'
import path from 'node:path'
import type { ContractCase } from '../src/types'

const db = new Database(path.resolve(import.meta.dir, '../fixtures/data/config/absdatabase.sqlite'), { readonly: true })
const itemId = (title: string) => db.query<{ id: string }, [string]>('SELECT id FROM libraryItems WHERE title = ?').get(title)!.id
const solo = itemId('Book Solo')
const book1 = itemId('Book 1')
db.close()

/** Each server scans its own copy of the media: inodes and change times inside the file lists differ, and the times of the scan. File birth times differ on Linux only. */
const fileMasks = ['"ino":"\\d+"', '"ctimeMs":[\\d.]+', '"birthtimeMs":[\\d.]+', '"updatedAt":\\d+']

export const cases: ContractCase[] = [
  {
    name: 'items: scan Book Solo as admin',
    method: 'POST',
    path: `/api/items/${solo}/scan`,
    as: 'admin',
    mutates: true,
    dbTables: ['libraryItems', 'books'],
    dbMasks: { libraryItems: fileMasks, books: fileMasks },
    allow: [
      // Of each server's own copy of the item folder.
      '/libraryItems/1/ino',
      '/libraryItems/1/mtime',
      '/libraryItems/1/ctime',
      '/libraryItems/1/birthtime',
      // Wall clock.
      '/libraryItems/1/lastScan',
      '/libraryItems/1/updatedAt',
      '/books/0/updatedAt',
      // Each server's own version.
      '/libraryItems/1/lastScanVersion'
    ]
  },
  { name: 'items: batch scan as admin', method: 'POST', path: '/api/items/batch/scan', as: 'admin', body: { libraryItemIds: [solo, book1] }, mutates: true }
]
