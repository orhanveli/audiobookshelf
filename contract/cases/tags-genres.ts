import { Database } from 'bun:sqlite'
import path from 'node:path'
import type { Actor, ContractCase } from '../src/types'

// Fixture: tag `adult` on Book 1; genres `Fiction` on Book Solo and Book 1, `Mystery` on Book Solo. Ids and row indexes come
// from the committed fixture so a rebuilt fixture keeps the cases valid.
const db = new Database(path.resolve(import.meta.dir, '../fixtures/data/config/absdatabase.sqlite'), { readonly: true })
const bookRows = db.query<{ id: string; title: string }, []>('SELECT id, title FROM books ORDER BY rowid').all()
const itemIdOf = (title: string) => db.query<{ id: string }, [string]>('SELECT li.id FROM libraryItems li JOIN books b ON b.id = li.mediaId WHERE b.title = ?').get(title)!.id
const bookSolo = itemIdOf('Book Solo')
const book1 = itemIdOf('Book 1')
db.close()

// A changed book row gets `updatedAt` = the write time on each server (legacy `media.update`).
const stamp = (title: string) => `/books/${bookRows.findIndex((b) => b.title === title)}/updatedAt`
const metadataOf = (itemId: string) => `<METADATA>/items/${itemId}/metadata.json`
const actors: Actor[] = ['root', 'admin', 'user', 'restricted', 'guest', 'tagged', 'apikey', 'anon']
// The client sends `encodeURIComponent(base64(name))`; legacy decodes the param once more and then base64.
const param = (name: string) => encodeURIComponent(Buffer.from(name).toString('base64'))

export const cases: ContractCase[] = [
  ...actors.map((as): ContractCase => ({ name: `tags: get all as ${as}`, method: 'GET', path: '/api/tags', as })),
  ...actors.map((as): ContractCase => ({ name: `genres: get all as ${as}`, method: 'GET', path: '/api/genres', as })),

  // Tags
  { name: 'tags: rename as user (403)', method: 'POST', path: '/api/tags/rename', body: { tag: 'adult', newTag: 'mature' }, as: 'user' },
  { name: 'tags: rename, empty body (400)', method: 'POST', path: '/api/tags/rename', body: {}, as: 'admin' },
  { name: 'tags: rename, missing newTag (400)', method: 'POST', path: '/api/tags/rename', body: { tag: 'adult' }, as: 'admin' },
  {
    name: 'tags: rename',
    method: 'POST',
    path: '/api/tags/rename',
    body: { tag: 'adult', newTag: 'mature' },
    as: 'admin',
    mutates: true,
    dbTables: ['books', 'podcasts'],
    files: [metadataOf(book1)],
    allow: [stamp('Book 1')]
  },
  // newTag already on the item: a merge (tagMerged true), the item is still rewritten.
  {
    name: 'tags: rename to an existing tag (merge)',
    method: 'POST',
    path: '/api/tags/rename',
    body: { tag: 'adult', newTag: 'adult' },
    as: 'admin',
    mutates: true,
    dbTables: ['books'],
    files: [metadataOf(book1)],
    allow: [stamp('Book 1')]
  },
  // Legacy does not check the names' type. A one-element array is its element to the query, but `includes` never finds it: nothing changes.
  { name: 'tags: rename, one-element array tag', method: 'POST', path: '/api/tags/rename', body: { tag: ['adult'], newTag: 'mature' }, as: 'admin', mutates: true, dbTables: ['books'] },
  // A number is stored as given.
  {
    name: 'tags: rename to a number',
    method: 'POST',
    path: '/api/tags/rename',
    body: { tag: 'adult', newTag: 5 },
    as: 'admin',
    mutates: true,
    dbTables: ['books'],
    files: [metadataOf(book1)],
    allow: [stamp('Book 1')]
  },
  { name: 'tags: rename an unused tag', method: 'POST', path: '/api/tags/rename', body: { tag: 'nope', newTag: 'other' }, as: 'admin', mutates: true, dbTables: ['books', 'podcasts'] },
  { name: 'tags: delete as user (403)', method: 'DELETE', path: `/api/tags/${param('adult')}`, as: 'user' },
  { name: 'tags: delete', method: 'DELETE', path: `/api/tags/${param('adult')}`, as: 'admin', mutates: true, dbTables: ['books', 'podcasts'], files: [metadataOf(book1)], allow: [stamp('Book 1')] },
  // One trailing slash still routes (Express `strict: false`); the param is the segment before it.
  {
    name: 'tags: delete with trailing slash',
    method: 'DELETE',
    path: `/api/tags/${param('adult')}/`,
    as: 'admin',
    mutates: true,
    dbTables: ['books', 'podcasts'],
    files: [metadataOf(book1)],
    allow: [stamp('Book 1')]
  },
  { name: 'tags: delete an unused tag', method: 'DELETE', path: `/api/tags/${param('nope')}`, as: 'admin', mutates: true, dbTables: ['books', 'podcasts'] },
  // Express cannot decode the param: its 400 page before the handler.
  { name: 'tags: delete, undecodable param (400)', method: 'DELETE', path: '/api/tags/%E0%A4%A', as: 'admin' },

  // Genres
  { name: 'genres: rename as user (403)', method: 'POST', path: '/api/genres/rename', body: { genre: 'Fiction', newGenre: 'Novel' }, as: 'user' },
  { name: 'genres: rename, empty body (400)', method: 'POST', path: '/api/genres/rename', body: {}, as: 'admin' },
  {
    name: 'genres: rename',
    method: 'POST',
    path: '/api/genres/rename',
    body: { genre: 'Fiction', newGenre: 'Novel' },
    as: 'admin',
    mutates: true,
    dbTables: ['books', 'podcasts'],
    files: [metadataOf(bookSolo), metadataOf(book1)],
    allow: [stamp('Book Solo'), stamp('Book 1')]
  },
  // Mystery -> Fiction: Book Solo already has Fiction (merge), Book 1 does not have Mystery and is left alone.
  {
    name: 'genres: rename to an existing genre (merge)',
    method: 'POST',
    path: '/api/genres/rename',
    body: { genre: 'Mystery', newGenre: 'Fiction' },
    as: 'admin',
    mutates: true,
    dbTables: ['books'],
    files: [metadataOf(bookSolo), metadataOf(book1)],
    allow: [stamp('Book Solo')]
  },
  { name: 'genres: delete as user (403)', method: 'DELETE', path: `/api/genres/${param('Fiction')}`, as: 'user' },
  {
    name: 'genres: delete',
    method: 'DELETE',
    path: `/api/genres/${param('Fiction')}`,
    as: 'admin',
    mutates: true,
    dbTables: ['books', 'podcasts'],
    files: [metadataOf(bookSolo), metadataOf(book1)],
    allow: [stamp('Book Solo'), stamp('Book 1')]
  },
  {
    name: 'genres: delete with trailing slash',
    method: 'DELETE',
    path: `/api/genres/${param('Mystery')}/`,
    as: 'admin',
    mutates: true,
    dbTables: ['books', 'podcasts'],
    files: [metadataOf(bookSolo)],
    allow: [stamp('Book Solo')]
  },
  { name: 'genres: delete, undecodable param (400)', method: 'DELETE', path: '/api/genres/%E0%A4%A', as: 'admin' }
]
