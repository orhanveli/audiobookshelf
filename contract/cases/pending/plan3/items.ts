// Never loaded (`cases/pending/` is not discovered). Plan 3: these success paths need the scanner (`LibraryScanPort.scanLibraryItem`);
// the no-op port answers the 500 page (awaited) or nothing (batch scan, which answers 200 before it scans). Their permission and 4xx cases are live in `cases/items-write.ts`.
// Move them into `cases/items-write.ts` when Plan 3 implements the ports.
import { Database } from 'bun:sqlite'
import path from 'node:path'
import type { ContractCase } from '../../../src/types'

const db = new Database(path.resolve(import.meta.dir, '../../../fixtures/data/config/absdatabase.sqlite'), { readonly: true })
const itemId = (title: string) => db.query<{ id: string }, [string]>('SELECT id FROM libraryItems WHERE title = ?').get(title)!.id
const solo = itemId('Book Solo')
const book1 = itemId('Book 1')
db.close()

export const itemsPlan3Pending: ContractCase[] = [
  { name: 'items: scan Book Solo as admin', method: 'POST', path: `/api/items/${solo}/scan`, as: 'admin', mutates: true, dbTables: ['libraryItems', 'books'] },
  { name: 'items: batch scan as admin', method: 'POST', path: '/api/items/batch/scan', as: 'admin', body: { libraryItemIds: [solo, book1] }, mutates: true, dbTables: ['libraryItems', 'books'] }
]
