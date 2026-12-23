// Plan 3 scanner (SC2): the events and rows of scans that run after the answer.
import { Database } from 'bun:sqlite'
import path from 'node:path'
import type { SocketCase } from '../src/types'

const db = new Database(path.resolve(import.meta.dir, '../fixtures/data/config/absdatabase.sqlite'), { readonly: true })
const itemId = (title: string) => db.query<{ id: string }, [string]>('SELECT id FROM libraryItems WHERE title = ?').get(title)!.id
const solo = itemId('Book Solo')
const book1 = itemId('Book 1')
db.close()

/** Each server scans its own copy of the media: inodes and change times inside the file lists differ, and the times of the scan. File birth times differ on Linux only. */
const fileMasks = ['"ino":"\\d+"', '"ctimeMs":[\\d.]+', '"birthtimeMs":[\\d.]+', '"updatedAt":\\d+']
/** The same values of a scanned item's row. `lastScanVersion` is each server's own version. */
const rowValues = (row: number) => ['ino', 'mtime', 'ctime', 'birthtime', 'lastScan', 'updatedAt', 'lastScanVersion'].map((column) => `/libraryItems/${row}/${column}`)
/** The same values in the item of the event at `index`. */
const itemValues = (index: number, audioFiles: number, libraryFiles: number) => {
  const item = `/admin/${index}/args/0`
  const lists = { 'media/audioFiles': audioFiles, 'media/tracks': audioFiles, libraryFiles }
  const files = Object.entries(lists).flatMap(([list, count]) => Array.from({ length: count }, (_, i) => `${item}/${list}/${i}`))
  return [
    ...['ino', 'mtimeMs', 'ctimeMs', 'birthtimeMs', 'lastScan', 'updatedAt', 'scanVersion'].map((key) => `${item}/${key}`),
    ...files.flatMap((file) => ['ino', 'updatedAt', 'metadata/ctimeMs', 'metadata/birthtimeMs', 'contentUrl'].map((key) => `${file}/${key}`))
  ]
}

export const socketCases: SocketCase[] = [
  {
    name: 'sockets: scanner batch scan of two books',
    clients: { admin: { as: 'admin' } },
    steps: [
      { connect: 'admin' },
      { client: 'admin', waitFor: 'init' },
      { http: { method: 'POST', path: '/api/items/batch/scan', as: 'admin', body: { libraryItemIds: [solo, book1] } } },
      { client: 'admin', waitFor: 'item_updated', timeoutMs: 30_000 },
      { client: 'admin', waitFor: 'item_updated', timeoutMs: 30_000 }
    ],
    record: { admin: ['item_updated', 'author_added', 'author_removed', 'authors_num_books_updated', 'series_removed'] },
    mutates: true,
    dbTables: ['libraryItems', 'books'],
    dbMasks: { libraryItems: fileMasks, books: fileMasks },
    // Book Solo: an m4b and a cover. Book 1: two mp3 files.
    allow: [...itemValues(0, 1, 2), ...itemValues(1, 2, 2), ...rowValues(1), ...rowValues(3), '/books/0/updatedAt', '/books/2/updatedAt']
  }
]
