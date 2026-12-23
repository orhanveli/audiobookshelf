import { Database } from 'bun:sqlite'
import path from 'node:path'
import type { ContractCase } from '../src/types'

// Ids from the committed fixture. Book 1: Author One (has an image, so never auto-removed), Series A #1, tag `adult` (hidden from
// `tagged`), an open RSS feed, two mp3 parts. Book Solo: Author Two (no other book), one m4b, cover.jpg. Ebook Only: primary epub.
// Fixture Podcast: two episodes, `user` progress. Only `root` may update and delete; `admin` may update, not delete.
const db = new Database(path.resolve(import.meta.dir, '../fixtures/data/config/absdatabase.sqlite'), { readonly: true })
const itemId = (title: string) => db.query<{ id: string }, [string]>('SELECT id FROM libraryItems WHERE title = ?').get(title)!.id
const ino = (title: string, filename: string) => db.query<{ ino: string }, [string, string]>("SELECT json_extract(f.value, '$.ino') AS ino FROM libraryItems li, json_each(li.libraryFiles) f WHERE li.title = ? AND json_extract(f.value, '$.metadata.filename') = ?").get(title, filename)!.ino
const book1 = itemId('Book 1')
const solo = itemId('Book Solo')
const ebook = itemId('Ebook Only')
const podcast = itemId('Fixture Podcast')
const files = {
  part1: ino('Book 1', '01.mp3'),
  part2: ino('Book 1', '02.mp3'),
  soloAudio: ino('Book Solo', 'book.m4b'),
  soloCover: ino('Book Solo', 'cover.jpg'),
  epub: ino('Ebook Only', 'book.epub'),
  ep1: ino('Fixture Podcast', 'ep1.mp3')
}
const tagged = db.query<{ id: string }, []>("SELECT id FROM users WHERE username = 'tagged'").get()!.id
db.close()
const grantTagged = [{ method: 'PATCH' as const, path: `/api/users/${tagged}`, as: 'root' as const, body: { permissions: { update: true, delete: true } } }]

const unknown = '00000000-0000-4000-8000-000000000000'
const media = (id: string) => `/api/items/${id}/media`
const mediaTables = ['libraryItems', 'books', 'authors', 'bookAuthors', 'series', 'bookSeries']
// Response and row values written at request time or created with a random id (allowed: they cannot match).
const itemStamp = ['/libraryItem/updatedAt']
const stamped = (table: string, row: number) => [`/${table}/${row}/updatedAt`]
// Upstream #5311: legacy keeps the duration when a track is disabled (porting/items.md; pinned in test/items/delete.test.ts)
const BOOK1_DURATION = '/books/2/duration'
const fresh = (table: string, row: number, cols = ['id', 'createdAt', 'updatedAt']) => cols.map((col) => `/${table}/${row}/${col}`)
const deleteTables = ['libraryItems', 'books', 'podcasts', 'podcastEpisodes', 'authors', 'bookAuthors', 'series', 'bookSeries', 'feeds', 'feedEpisodes', 'mediaProgresses', 'playlistMediaItems']
// P2-R47: legacy destroys the book without awaiting, so its author check can race and keep an author left with no book; the port always removes it (test/items/delete.test.ts)
const deleteTablesLastAuthor = deleteTables.filter((t) => t !== 'authors')

export const cases: ContractCase[] = [
  // PATCH /items/:id/media: permission and validation paths (nothing written)
  { name: 'items: update media as guest (403)', method: 'PATCH', path: media(solo), as: 'guest', body: { metadata: { title: 'X' } } },
  { name: 'items: update media of a hidden item as tagged (403)', method: 'PATCH', path: media(book1), as: 'tagged', body: { metadata: { title: 'X' } } },
  { name: 'items: update media as user (403)', method: 'PATCH', path: media(solo), as: 'user', body: { metadata: { title: 'X' } } },
  { name: 'items: update media as anon (401)', method: 'PATCH', path: media(solo), as: 'anon', body: { metadata: { title: 'X' } } },
  { name: 'items: update media of an unknown item as root (404)', method: 'PATCH', path: media(unknown), as: 'root', body: { metadata: { title: 'X' } } },
  { name: 'items: update media with nothing changed as admin', method: 'PATCH', path: media(solo), as: 'admin', body: { metadata: { title: 'Book Solo' } } },
  { name: 'items: update podcast media with a bad cron as admin (400)', method: 'PATCH', path: media(podcast), as: 'admin', body: { autoDownloadSchedule: 'not a cron' } },

  // Book Solo metadata, one pair: fields, then authors (a new one), then series (a new one), then Author Two and New Series dropped.
  // Fixture row order: libraryItems [podcast, Book Solo, Ebook Only, Book 1], books [Book Solo, Ebook Only, Book 1], authors [Two, Three, One],
  // bookAuthors [Book Solo, Ebook Only, Book 1], series [Series A], bookSeries [Book 1]. `stamped`: rows whose updatedAt is the write time;
  // `fresh`: rows created here (random id, write-time timestamps). Values that cannot match; nothing else is allowed to differ.
  {
    name: 'items: update Book Solo fields as admin',
    method: 'PATCH',
    path: media(solo),
    as: 'admin',
    body: { metadata: { title: 'The Solo', subtitle: 'Sub', publishedYear: 2001, description: '<p>ok</p><script>x</script>', narrators: ['N1', 'N2'], genres: ['G'], explicit: false, abridged: 1 }, tags: ['t1'] },
    mutates: true,
    pairGroup: 'items-write-solo-meta',
    dbTables: mediaTables,
    allow: [...itemStamp, ...stamped('libraryItems', 1), ...stamped('books', 0)]
  },
  {
    name: 'items: update Book Solo authors with a new author as admin',
    method: 'PATCH',
    path: media(solo),
    as: 'admin',
    body: { metadata: { authors: [{ name: 'Author Two' }, { name: ' New Author ' }, { name: 'new author' }, { name: 5 }] } },
    mutates: true,
    pairGroup: 'items-write-solo-meta',
    dbTables: mediaTables,
    allow: [...itemStamp, '/libraryItem/media/metadata/authors/1/id', ...stamped('libraryItems', 1), ...stamped('books', 0), ...fresh('authors', 3), ...fresh('bookAuthors', 3, ['id', 'createdAt', 'authorId'])]
  },
  {
    name: 'items: update Book Solo series with a new series as admin',
    method: 'PATCH',
    path: media(solo),
    as: 'admin',
    body: {
      metadata: {
        series: [
          { name: 'New Series', sequence: '2' },
          { name: 'Series A', sequence: 3 }
        ]
      }
    },
    mutates: true,
    pairGroup: 'items-write-solo-meta',
    dbTables: mediaTables,
    allow: [...itemStamp, '/libraryItem/media/metadata/authors/1/id', '/libraryItem/media/metadata/series/0/id', ...stamped('libraryItems', 1), ...stamped('books', 0), ...fresh('authors', 3), ...fresh('bookAuthors', 3, ['id', 'createdAt', 'authorId']), ...fresh('series', 1), ...fresh('bookSeries', 1, ['id', 'createdAt', 'seriesId']), ...fresh('bookSeries', 2, ['id', 'createdAt'])]
  },
  {
    name: 'items: update Book Solo authors and series, removing Author Two as admin',
    method: 'PATCH',
    path: media(solo),
    as: 'admin',
    body: { metadata: { authors: [{ name: 'New Author' }], series: [{ name: 'Series A', sequence: '3' }] } },
    mutates: true,
    pairGroup: 'items-write-solo-meta',
    dbTables: mediaTables,
    // Author Two and New Series are deleted: New Author is authors/2 and its link bookAuthors/2; Book Solo's Series A link is bookSeries/1
    allow: [...itemStamp, '/libraryItem/media/metadata/authors/0/id', ...stamped('libraryItems', 1), ...stamped('books', 0), ...fresh('authors', 2), ...fresh('bookAuthors', 2, ['id', 'createdAt', 'authorId']), ...fresh('bookSeries', 1, ['id', 'createdAt'])]
  },

  // Book Solo chapters and a file delete, one pair (only libraryItems and books are compared).
  {
    name: 'items: update Book Solo chapters as admin',
    method: 'POST',
    path: `/api/items/${solo}/chapters`,
    as: 'admin',
    body: {
      chapters: [
        { title: 'One', start: 0, end: 1 },
        { title: 'Two', start: 1, end: 2.5 },
        { title: 'Three', start: 2.5, end: 3 }
      ]
    },
    mutates: true,
    pairGroup: 'items-write-solo-files',
    dbTables: ['libraryItems', 'books'],
    files: [`<METADATA>/items/${solo}/metadata.json`],
    allow: [...stamped('books', 0)]
  },
  {
    name: 'items: update Book Solo chapters, same count as admin',
    method: 'POST',
    path: `/api/items/${solo}/chapters`,
    as: 'admin',
    body: {
      chapters: [
        { title: 'One', start: 0, end: 1 },
        { title: 'Second', start: 1, end: 2.5 },
        { title: 'Three', start: 2.5, end: 3 }
      ]
    },
    mutates: true,
    pairGroup: 'items-write-solo-files',
    dbTables: ['books'],
    allow: [...stamped('books', 0)]
  },
  {
    name: 'items: update Book Solo chapters unchanged as admin',
    method: 'POST',
    path: `/api/items/${solo}/chapters`,
    as: 'admin',
    body: {
      chapters: [
        { title: 'One', start: 0, end: 1 },
        { title: 'Second', start: 1, end: 2.5 },
        { title: 'Three', start: 2.5, end: 3 }
      ]
    },
    mutates: true,
    pairGroup: 'items-write-solo-files',
    dbTables: ['books'],
    allow: [...stamped('books', 0)]
  },
  {
    name: 'items: delete the Book Solo cover file as root',
    method: 'DELETE',
    path: `/api/items/${solo}/file/${files.soloCover}`,
    as: 'root',
    mutates: true,
    pairGroup: 'items-write-solo-files',
    dbTables: ['libraryItems', 'books'],
    files: ['<MEDIA>/books/Author Two/Book Solo/cover.jpg', '<MEDIA>/books/Author Two/Book Solo/book.m4b'],
    allow: [...stamped('libraryItems', 1), ...stamped('books', 0)]
  },
  {
    name: 'items: hard delete Book Solo as root',
    method: 'DELETE',
    path: `/api/items/${solo}?hard=1`,
    as: 'root',
    mutates: true,
    dbTables: deleteTablesLastAuthor,
    files: ['<MEDIA>/books/Author Two/Book Solo/book.m4b', '<MEDIA>/books/Author Two/Book Solo/cover.jpg']
  },

  // Chapters: validation paths (nothing written)
  { name: 'items: update chapters with a string end as admin (400)', method: 'POST', path: `/api/items/${solo}/chapters`, as: 'admin', body: { chapters: [{ title: 'One', start: 0, end: '1' }] } },
  // Legacy has no overlap or order check: overlapping chapters are saved as sent
  {
    name: 'items: update chapters that overlap as admin',
    method: 'POST',
    path: `/api/items/${solo}/chapters`,
    as: 'admin',
    body: {
      chapters: [
        { title: 'One', start: 0, end: 2 },
        { title: 'Two', start: 1, end: 3 }
      ]
    },
    mutates: true,
    dbTables: ['libraryItems', 'books'],
    files: [`<METADATA>/items/${solo}/metadata.json`],
    allow: [...stamped('books', 0)]
  },
  { name: 'items: update chapters without a title as admin (400)', method: 'POST', path: `/api/items/${solo}/chapters`, as: 'admin', body: { chapters: [{ start: 0, end: 1 }] } },
  { name: 'items: update chapters without an array as admin (400)', method: 'POST', path: `/api/items/${solo}/chapters`, as: 'admin', body: { chapters: 'x' } },
  { name: 'items: update chapters of an ebook-only item as admin (500)', method: 'POST', path: `/api/items/${ebook}/chapters`, as: 'admin', body: { chapters: [] } },
  { name: 'items: update chapters of a podcast as admin (500)', method: 'POST', path: `/api/items/${podcast}/chapters`, as: 'admin', body: { chapters: [] } },
  { name: 'items: update chapters as guest (403)', method: 'POST', path: `/api/items/${solo}/chapters`, as: 'guest', body: { chapters: [] } },

  // Book 1, one pair: track order, then dropping its series (Series A empties), then a soft delete (feed closed, progress gone)
  { name: 'items: update tracks of a podcast as admin (400)', method: 'PATCH', path: `/api/items/${podcast}/tracks`, as: 'admin', body: { orderedFileData: [{ ino: files.ep1 }] } },
  { name: 'items: update tracks with an empty list as admin (400)', method: 'PATCH', path: `/api/items/${book1}/tracks`, as: 'admin', body: { orderedFileData: [] } },
  { name: 'items: update tracks with an unknown ino as admin (400)', method: 'PATCH', path: `/api/items/${book1}/tracks`, as: 'admin', body: { orderedFileData: [{ ino: files.soloAudio }] } },
  { name: 'items: update tracks without a body as admin (400)', method: 'PATCH', path: `/api/items/${book1}/tracks`, as: 'admin' },
  {
    name: 'items: reorder Book 1 tracks as admin',
    method: 'PATCH',
    path: `/api/items/${book1}/tracks`,
    as: 'admin',
    body: { orderedFileData: [{ ino: files.part2 }, { ino: files.part1 }] },
    mutates: true,
    pairGroup: 'items-write-book1',
    dbTables: ['libraryItems', 'books'],
    allow: [...stamped('books', 2)]
  },
  {
    name: 'items: exclude a Book 1 track as admin',
    method: 'PATCH',
    path: `/api/items/${book1}/tracks`,
    as: 'admin',
    body: { orderedFileData: [{ ino: files.part1, exclude: true }, { ino: files.part2 }] },
    mutates: true,
    pairGroup: 'items-write-book1',
    dbTables: ['books'],
    allow: [...stamped('books', 2), BOOK1_DURATION]
  },
  {
    name: 'items: drop the Book 1 series as admin (Series A removed)',
    method: 'PATCH',
    path: media(book1),
    as: 'admin',
    body: { metadata: { series: [] } },
    mutates: true,
    pairGroup: 'items-write-book1',
    dbTables: mediaTables.concat('feeds'),
    allow: [...itemStamp, ...stamped('libraryItems', 3), ...stamped('books', 2), BOOK1_DURATION]
  },
  { name: 'items: delete Book 1 as admin (403, no delete permission)', method: 'DELETE', path: `/api/items/${book1}`, as: 'admin' },
  { name: 'items: delete Book 1 as tagged (403, hidden)', method: 'DELETE', path: `/api/items/${book1}`, as: 'tagged' },
  {
    name: 'items: delete Book 1 as root',
    method: 'DELETE',
    path: `/api/items/${book1}`,
    as: 'root',
    mutates: true,
    pairGroup: 'items-write-book1',
    dbTables: deleteTables,
    files: ['<MEDIA>/books/Author One/Series A/Book 1/01.mp3']
  },

  // Ebook status: primary to supplementary and back
  { name: 'items: ebook status of an audio file as admin (400)', method: 'PATCH', path: `/api/items/${solo}/ebook/${files.soloAudio}/status`, as: 'admin' },
  { name: 'items: ebook status on a podcast as admin (400)', method: 'PATCH', path: `/api/items/${podcast}/ebook/${files.ep1}/status`, as: 'admin' },
  { name: 'items: ebook status of an unknown file as admin (404)', method: 'PATCH', path: `/api/items/${ebook}/ebook/1/status`, as: 'admin' },
  { name: 'items: ebook status as guest (403)', method: 'PATCH', path: `/api/items/${ebook}/ebook/${files.epub}/status`, as: 'guest' },
  { name: 'items: ebook to supplementary as admin', method: 'PATCH', path: `/api/items/${ebook}/ebook/${files.epub}/status`, as: 'admin', mutates: true, pairGroup: 'items-write-ebook', dbTables: ['libraryItems', 'books'], allow: [...stamped('libraryItems', 2), ...stamped('books', 1)] },
  { name: 'items: ebook back to primary as admin', method: 'PATCH', path: `/api/items/${ebook}/ebook/${files.epub}/status`, as: 'admin', mutates: true, pairGroup: 'items-write-ebook', dbTables: ['libraryItems', 'books'], allow: [...stamped('libraryItems', 2), ...stamped('books', 1)] },

  // Podcast: auto download on, then an episode file deleted (its progress and playlist entries go)
  {
    name: 'items: update podcast auto download as admin',
    method: 'PATCH',
    path: media(podcast),
    as: 'admin',
    body: { autoDownloadEpisodes: true, autoDownloadSchedule: '0 1 * * *', maxEpisodesToKeep: 3, metadata: { title: 'The Podcast', type: 'serial', explicit: true, genres: ['News'] }, tags: [] },
    mutates: true,
    pairGroup: 'items-write-podcast',
    dbTables: ['libraryItems', 'podcasts'],
    allow: [...itemStamp, ...stamped('libraryItems', 0), ...stamped('podcasts', 0)]
  },
  {
    name: 'items: delete a podcast episode file as root',
    method: 'DELETE',
    path: `/api/items/${podcast}/file/${files.ep1}`,
    as: 'root',
    mutates: true,
    pairGroup: 'items-write-podcast',
    dbTables: ['libraryItems', 'podcasts', 'podcastEpisodes', 'mediaProgresses', 'playlistMediaItems'],
    allow: [...stamped('libraryItems', 0), ...stamped('podcasts', 0)],
    files: ['<MEDIA>/podcasts/Fixture Podcast/ep1.mp3']
  },
  { name: 'items: delete a file as admin (403, no delete permission)', method: 'DELETE', path: `/api/items/${solo}/file/${files.soloCover}`, as: 'admin' },
  { name: 'items: delete an unknown file as root (404)', method: 'DELETE', path: `/api/items/${solo}/file/1`, as: 'root' },

  // batch/delete
  { name: 'items: batch delete as admin (403)', method: 'POST', path: '/api/items/batch/delete', as: 'admin', body: { libraryItemIds: [ebook] } },
  { name: 'items: batch delete as anon (401)', method: 'POST', path: '/api/items/batch/delete', as: 'anon', body: { libraryItemIds: [ebook] } },
  { name: 'items: batch delete empty as root (400)', method: 'POST', path: '/api/items/batch/delete', as: 'root', body: { libraryItemIds: [] } },
  { name: 'items: batch delete a string as root (400)', method: 'POST', path: '/api/items/batch/delete', as: 'root', body: { libraryItemIds: ebook } },
  { name: 'items: batch delete without a body as root (400)', method: 'POST', path: '/api/items/batch/delete', as: 'root' },
  { name: 'items: batch delete unknown as root (404)', method: 'POST', path: '/api/items/batch/delete', as: 'root', body: { libraryItemIds: [unknown] } },
  {
    name: 'items: batch hard delete Ebook Only and the podcast as root',
    method: 'POST',
    path: '/api/items/batch/delete?hard=1',
    as: 'root',
    body: { libraryItemIds: [ebook, podcast, unknown] },
    mutates: true,
    dbTables: deleteTablesLastAuthor,
    files: ['<MEDIA>/books/Author Three/Ebook Only/book.epub', '<MEDIA>/podcasts/Fixture Podcast/ep2.mp3']
  },

  // batch/update
  { name: 'items: batch update as user (403)', method: 'POST', path: '/api/items/batch/update', as: 'user', body: [{ id: ebook, mediaPayload: {} }] },
  { name: 'items: batch update empty as admin (400)', method: 'POST', path: '/api/items/batch/update', as: 'admin', body: [] },
  { name: 'items: batch update an object as admin (400)', method: 'POST', path: '/api/items/batch/update', as: 'admin', body: { id: ebook } },
  {
    name: 'items: batch update a duplicate id as admin (400)',
    method: 'POST',
    path: '/api/items/batch/update',
    as: 'admin',
    body: [
      { id: ebook, mediaPayload: {} },
      { id: ebook, mediaPayload: {} }
    ]
  },
  { name: 'items: batch update without ids as admin (400)', method: 'POST', path: '/api/items/batch/update', as: 'admin', body: [{ mediaPayload: {} }] },
  {
    name: 'items: batch update unknown as admin (404)',
    method: 'POST',
    path: '/api/items/batch/update',
    as: 'admin',
    body: [
      { id: ebook, mediaPayload: {} },
      { id: unknown, mediaPayload: {} }
    ]
  },
  {
    name: 'items: batch update as admin',
    method: 'POST',
    path: '/api/items/batch/update',
    as: 'admin',
    body: [
      { id: ebook, mediaPayload: { metadata: { title: 'Ebook Renamed', authors: [{ name: 'Batch Author' }], series: [{ name: 'Batch Series' }] }, tags: ['b'] } },
      { id: solo, mediaPayload: { metadata: { title: 'Book Solo' } } },
      { id: podcast, mediaPayload: { autoDownloadSchedule: 'bad', autoDownloadEpisodes: true } }
    ],
    mutates: true,
    dbTables: mediaTables.concat('podcasts'),
    allow: [...stamped('libraryItems', 2), ...stamped('books', 1), ...fresh('authors', 2), ...fresh('bookAuthors', 2, ['id', 'createdAt', 'authorId']), ...fresh('series', 1), ...fresh('bookSeries', 1, ['id', 'createdAt', 'seriesId'])]
  },

  // Plan 3 routes: the permission and 4xx paths are live (success cases in p3-scanner-items.ts and p3-media-tools-items.ts)
  { name: 'items: scan as user (403)', method: 'POST', path: `/api/items/${solo}/scan`, as: 'user' },
  { name: 'items: scan as admin-less guest (403)', method: 'POST', path: `/api/items/${solo}/scan`, as: 'guest' },
  { name: 'items: batch scan as user (403)', method: 'POST', path: '/api/items/batch/scan', as: 'user', body: { libraryItemIds: [solo] } },
  { name: 'items: batch scan empty as admin (400)', method: 'POST', path: '/api/items/batch/scan', as: 'admin', body: { libraryItemIds: [] } },
  { name: 'items: batch scan unknown as admin (400)', method: 'POST', path: '/api/items/batch/scan', as: 'admin', body: { libraryItemIds: [unknown] } },
  { name: 'items: ffprobe as user (403)', method: 'GET', path: `/api/items/${solo}/ffprobe/${files.soloAudio}`, as: 'user' },
  { name: 'items: ffprobe of a non-audio file as admin (404)', method: 'GET', path: `/api/items/${solo}/ffprobe/${files.soloCover}`, as: 'admin' },
  { name: 'items: ffprobe of an unknown file as admin (404)', method: 'GET', path: `/api/items/${solo}/ffprobe/1`, as: 'admin' },
  { name: 'items: metadata object as user (403)', method: 'GET', path: `/api/items/${solo}/metadata-object`, as: 'user' },
  { name: 'items: metadata object of an ebook-only item as admin (400)', method: 'GET', path: `/api/items/${ebook}/metadata-object`, as: 'admin' },
  { name: 'items: metadata object of a podcast as admin (400)', method: 'GET', path: `/api/items/${podcast}/metadata-object`, as: 'admin' },

  // `tagged` cannot see Book 1 (tag `adult`); root gives it `update` and `delete` first (A3's PATCH /users/:id), so the 403 is the batch
  // access check (`ensureUserCanAccessLibraryItemsForBatch`), not the permission check. Nothing is written.
  {
    name: 'items: batch update with a hidden id as tagged with update (403)',
    method: 'POST',
    path: '/api/items/batch/update',
    as: 'tagged',
    setup: grantTagged,
    mutates: true,
    body: [
      { id: ebook, mediaPayload: { tags: ['x'] } },
      { id: book1, mediaPayload: { tags: ['x'] } }
    ]
  },
  { name: 'items: batch delete with a hidden id as tagged with delete (403)', method: 'POST', path: '/api/items/batch/delete', as: 'tagged', setup: grantTagged, mutates: true, body: { libraryItemIds: [ebook, book1] } }
]
