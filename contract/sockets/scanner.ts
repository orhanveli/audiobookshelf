// Plan 3 scanner (SC2): the events and rows of scans that run after the answer.
import { Database } from 'bun:sqlite'
import path from 'node:path'
import type { ContractRequest, SocketCase } from '../src/types'

const db = new Database(path.resolve(import.meta.dir, '../fixtures/data/config/absdatabase.sqlite'), { readonly: true })
const itemId = (title: string) => db.query<{ id: string }, [string]>('SELECT id FROM libraryItems WHERE title = ?').get(title)!.id
const solo = itemId('Book Solo')
const book1 = itemId('Book 1')
const bookLibrary = db.query<{ id: string }, []>("SELECT id FROM libraries WHERE mediaType = 'book'").get()!.id
const bookFolder = db.query<{ id: string }, [string]>('SELECT id FROM libraryFolders WHERE libraryId = ?').get(bookLibrary)!.id
db.close()

/** Each server scans its own copy of the media: inodes and change times inside the file lists differ, and the times of the scan. File birth times differ on Linux only. */
const fileMasks = ['"ino":"\\d+"', '"ctimeMs":[\\d.]+', '"birthtimeMs":[\\d.]+', '"updatedAt":\\d+']
/** The same values of a scanned item's row. `lastScanVersion` is each server's own version. */
const rowValues = (row: number) => ['ino', 'mtime', 'ctime', 'birthtime', 'lastScan', 'updatedAt', 'lastScanVersion'].map((column) => `/libraryItems/${row}/${column}`)
/** The same values in the item of an event. */
const itemValues = (item: string, audioFiles: number, libraryFiles: number) => {
  const lists = { 'media/audioFiles': audioFiles, 'media/tracks': audioFiles, libraryFiles }
  const files = Object.entries(lists).flatMap(([list, count]) => Array.from({ length: count }, (_, i) => `${item}/${list}/${i}`))
  return [
    ...['ino', 'mtimeMs', 'ctimeMs', 'birthtimeMs', 'lastScan', 'updatedAt', 'scanVersion'].map((key) => `${item}/${key}`),
    ...files.flatMap((file) => ['ino', 'updatedAt', 'metadata/ctimeMs', 'metadata/birthtimeMs', 'contentUrl'].map((key) => `${file}/${key}`))
  ]
}

/** A list of an event's item: where it is, and how many entries it has. */
type List = [path: string, count: number]
const each = ([list, count]: List, keys: string[]) => Array.from({ length: count }, (_, i) => keys.map((key) => `${list}/${i}/${key}`)).flat()
/** Values of a file that differ between the servers: as above, and when it was added. */
const fileValues = ['ino', 'addedAt', 'updatedAt', 'metadata/ctimeMs', 'metadata/birthtimeMs']
/** An item a scan added: also its random ids, and when it was added. */
const addedItemValues = (item: string, mediaIds: string[], files: List[]) => [
  ...['id', 'ino', 'libraryId', 'folderId', 'mtimeMs', 'ctimeMs', 'birthtimeMs', 'addedAt', 'updatedAt', 'lastScan', 'scanVersion'].map((key) => `${item}/${key}`),
  ...mediaIds.map((key) => `${item}/media/${key}`),
  ...files.flatMap(([list, count]) => each([`${item}/${list}`, count], fileValues))
]
const addedRow = (table: string, row: number, more: string[] = []) => ['id', 'createdAt', 'updatedAt', ...more].map((column) => `/${table}/${row}/${column}`)
const addedItemRow = (row: number) => [...rowValues(row), ...addedRow('libraryItems', row, ['mediaId', 'libraryId', 'libraryFolderId'])]
/** The task's random id and the times it took, in its events at these places. */
const taskValues = (client: string, started: number | null, finished: number) => [
  ...(started === null ? [] : [`/${client}/${started}/args/0/id`, `/${client}/${started}/args/0/startedAt`]),
  ...['id', 'startedAt', 'finishedAt', 'data/scanResults/elapsed', 'data/scanResults/text'].map((key) => `/${client}/${finished}/args/0/${key}`)
]
const addedLibraryRow = addedRow('libraries', 2, ['lastScan', 'lastScanVersion'])
const addedFileMasks = [...fileMasks, '"addedAt":\\d+']

const createLibrary = (mediaType: 'book' | 'podcast'): ContractRequest => ({ method: 'POST', path: '/api/libraries', as: 'admin', body: { name: 'Scan Fixture', mediaType, folders: [{ fullPath: `{{media}}/${mediaType}s` }] } })
// Matching goes to the stub server, never to a public host (as contract/cases/match.ts).
const matchAllSetup: ContractRequest[] = [
  { method: 'POST', path: '/api/custom-metadata-providers', as: 'admin', body: { name: 'Stub', url: '{{stubOrigin}}/metadata', mediaType: 'book' } },
  { method: 'PATCH', path: `/api/libraries/${bookLibrary}`, as: 'admin', body: { provider: 'custom-{{setup.0.provider.id}}' } }
]
const SCAN_EVENTS = ['task_started', 'task_finished', 'items_added', 'items_updated', 'author_added', 'author_removed', 'authors_num_books_updated', 'series_removed']
const scanSteps = (request: ContractRequest): SocketCase['steps'] => [{ connect: 'admin' }, { client: 'admin', waitFor: 'init' }, { http: request }, { client: 'admin', waitFor: 'task_finished', timeoutMs: 30_000 }]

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
    allow: [...itemValues('/admin/0/args/0', 1, 2), ...itemValues('/admin/1/args/0', 2, 2), ...rowValues(1), ...rowValues(3), '/books/0/updatedAt', '/books/2/updatedAt']
  },
  {
    name: 'sockets: library scan emits task and item events',
    clients: { admin: { as: 'admin' } },
    setup: [createLibrary('book')],
    steps: scanSteps({ method: 'POST', path: '/api/libraries/{{setup.0.id}}/scan', as: 'admin' }),
    record: { admin: SCAN_EVENTS },
    mutates: true,
    dbTables: ['libraryItems', 'books', 'authors', 'series', 'bookAuthors', 'bookSeries', 'libraries'],
    dbMasks: { libraryItems: addedFileMasks, books: addedFileMasks },
    // 1-3 author_added, 4 items_added: Book Solo (an m4b and a cover), Ebook Only, Book 1 (two mp3 files).
    allow: [
      ...taskValues('admin', 0, 5),
      '/admin/0/args/0/data/libraryId',
      '/admin/5/args/0/data/libraryId',
      ...[1, 2, 3].flatMap((i) => ['id', 'libraryId', 'addedAt', 'updatedAt'].map((key) => `/admin/${i}/args/0/${key}`)),
      ...addedItemValues('/admin/4/args/0/0', ['id', 'libraryItemId', 'metadata/authors/0/id', 'tracks/0/contentUrl'], [['media/audioFiles', 1], ['media/tracks', 1], ['libraryFiles', 2]]),
      ...addedItemValues('/admin/4/args/0/1', ['id', 'libraryItemId', 'metadata/authors/0/id', ...fileValues.map((key) => `ebookFile/${key}`)], [['libraryFiles', 1]]),
      ...addedItemValues('/admin/4/args/0/2', ['id', 'libraryItemId', 'metadata/authors/0/id', 'metadata/series/0/id', 'tracks/0/contentUrl', 'tracks/1/contentUrl'], [['media/audioFiles', 2], ['media/tracks', 2], ['libraryFiles', 2]]),
      ...[4, 5, 6].flatMap(addedItemRow),
      ...[3, 4, 5].flatMap((row) => [...addedRow('books', row), ...addedRow('authors', row, ['libraryId']), ...['id', 'bookId', 'authorId', 'createdAt'].map((column) => `/bookAuthors/${row}/${column}`)]),
      ...addedRow('series', 1, ['libraryId']),
      ...['id', 'bookId', 'seriesId', 'createdAt'].map((column) => `/bookSeries/1/${column}`),
      ...addedLibraryRow
    ]
  },
  {
    name: 'sockets: library scan of a podcast library',
    clients: { admin: { as: 'admin' } },
    setup: [createLibrary('podcast')],
    steps: scanSteps({ method: 'POST', path: '/api/libraries/{{setup.0.id}}/scan', as: 'admin' }),
    record: { admin: SCAN_EVENTS },
    mutates: true,
    dbTables: ['libraryItems', 'podcasts', 'podcastEpisodes'],
    dbMasks: { libraryItems: addedFileMasks, podcastEpisodes: addedFileMasks },
    // 1 items_added: a podcast of two episodes.
    allow: [
      ...taskValues('admin', 0, 2),
      '/admin/0/args/0/data/libraryId',
      '/admin/2/args/0/data/libraryId',
      ...addedItemValues('/admin/1/args/0/0', ['id', 'libraryItemId'], [['libraryFiles', 2]]),
      ...each(['/admin/1/args/0/0/media/episodes', 2], ['id', 'libraryItemId', 'podcastId', 'addedAt', 'updatedAt', 'audioTrack/contentUrl', ...fileValues.flatMap((key) => [`audioFile/${key}`, `audioTrack/${key}`])]),
      ...addedItemRow(4),
      ...addedRow('podcasts', 1),
      ...[2, 3].flatMap((row) => addedRow('podcastEpisodes', row, ['podcastId']))
    ]
  },
  {
    name: 'sockets: forced rescan of the fixture books library',
    clients: { admin: { as: 'admin' } },
    steps: scanSteps({ method: 'POST', path: `/api/libraries/${bookLibrary}/scan?force=1`, as: 'admin' }),
    record: { admin: SCAN_EVENTS },
    mutates: true,
    dbTables: ['libraryItems', 'books', 'authors', 'series', 'bookAuthors', 'bookSeries', 'libraries'],
    dbMasks: { libraryItems: fileMasks, books: fileMasks },
    // 1 items_updated: Book Solo, Ebook Only, Book 1.
    allow: [
      ...taskValues('admin', 0, 2),
      ...itemValues('/admin/1/args/0/0', 1, 2),
      ...itemValues('/admin/1/args/0/1', 0, 1),
      ...['ino', 'updatedAt', 'metadata/ctimeMs', 'metadata/birthtimeMs'].map((key) => `/admin/1/args/0/1/media/ebookFile/${key}`),
      ...itemValues('/admin/1/args/0/2', 2, 2),
      ...[1, 2, 3].flatMap(rowValues),
      ...[0, 1, 2].map((row) => `/books/${row}/updatedAt`),
      ...['lastScan', 'lastScanVersion', 'updatedAt'].map((column) => `/libraries/0/${column}`)
    ]
  },
  {
    name: 'sockets: cancel_scan: from a user does not cancel a running scan',
    clients: { root: { as: 'root' }, user: { as: 'user' } },
    steps: [{ connect: 'root' }, { client: 'root', waitFor: 'init' }, { connect: 'user' }, { client: 'user', waitFor: 'init' }, { http: { method: 'POST', path: `/api/libraries/${bookLibrary}/scan`, as: 'root' } }, { client: 'root', waitFor: 'task_started' }, { client: 'user', emit: 'cancel_scan', args: [bookLibrary] }, { client: 'root', waitFor: 'task_finished', timeoutMs: 30_000 }],
    record: { root: ['task_finished'], user: [] },
    mutates: true,
    allow: taskValues('root', null, 0)
  },
  {
    // The control for the case above, which cannot tell when its cancel came too late: the same cancel from an admin. A second scan
    // has something to update only when the first one was canceled in time; else `late` waits in vain, and the case fails.
    name: 'sockets: cancel_scan: from an admin cancels a running scan',
    clients: { root: { as: 'root' }, late: { as: 'root' } },
    steps: [{ connect: 'root' }, { client: 'root', waitFor: 'init' }, { http: { method: 'POST', path: `/api/libraries/${bookLibrary}/scan`, as: 'root' } }, { client: 'root', waitFor: 'task_started' }, { client: 'root', emit: 'cancel_scan', args: [bookLibrary] }, { client: 'root', waitFor: 'task_finished', timeoutMs: 30_000 },
      { connect: 'late' }, { client: 'late', waitFor: 'init' }, { http: { method: 'POST', path: `/api/libraries/${bookLibrary}/scan`, as: 'root' } }, { client: 'late', waitFor: 'items_updated' }, { client: 'late', waitFor: 'task_finished', timeoutMs: 30_000 }],
    record: { root: ['task_finished'], late: [] },
    mutates: true,
    // How many items were scanned when the cancel arrived depends on timing.
    allow: [...taskValues('root', null, 0), '/root/0/args/0/data/scanResults/updated', ...taskValues('root', null, 1), '/root/1/args/0/data/scanResults/updated']
  },
  {
    name: 'sockets: tasks: match-all emits task_started and task_finished',
    clients: { admin: { as: 'admin' } },
    setup: matchAllSetup,
    steps: scanSteps({ method: 'GET', path: `/api/libraries/${bookLibrary}/matchall`, as: 'admin' }),
    record: { admin: ['task_started', 'task_finished'] },
    mutates: true,
    allow: taskValues('admin', 0, 1)
  },
  {
    // The upload only writes the file: the item comes from the watcher. The file is no real epub, so its metadata cannot be read.
    name: 'sockets: watcher batch adds an item',
    clients: { admin: { as: 'admin' } },
    steps: [
      { connect: 'admin' },
      { client: 'admin', waitFor: 'init' },
      { http: { method: 'POST', path: '/api/upload', as: 'admin', multipart: { fields: { title: 'Watched', library: bookLibrary, folder: bookFolder }, files: [{ field: '0', filename: 'book.epub', content: 'not a zip' }] } } },
      // The batch waits 10 s after the last event.
      { client: 'admin', waitFor: 'item_added', timeoutMs: 20_000 },
      { client: 'admin', waitFor: 'task_finished' }
    ],
    record: { admin: [...SCAN_EVENTS, 'item_added', 'item_updated'] },
    mutates: true,
    dbTables: ['libraryItems', 'books', 'authors', 'series'],
    // Each server wrote its own file, so its change time differs too.
    dbMasks: { libraryItems: [...addedFileMasks, '"mtimeMs":[\\d.]+'], books: [...addedFileMasks, '"mtimeMs":[\\d.]+'] },
    // 0 task_started, 1 item_added, 2 task_finished. The text of the results has no time in it and is compared.
    allow: [
      ...taskValues('admin', 0, 2).filter((path) => !path.endsWith('/text')),
      ...addedItemValues('/admin/1/args/0', ['id', 'libraryItemId', ...[...fileValues, 'metadata/mtimeMs'].map((key) => `ebookFile/${key}`)], [['libraryFiles', 1]]),
      '/admin/1/args/0/libraryFiles/0/metadata/mtimeMs',
      ...addedItemRow(4),
      ...addedRow('books', 3)
    ]
  }
]
