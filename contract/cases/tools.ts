import { Database } from 'bun:sqlite'
import path from 'node:path'
import type { Actor, ContractCase } from '../src/types'

// Fixture: Book Solo and Book 1 have audio files, Ebook Only none; no item is missing. Book Solo is explicit: the hidden-item
// cases turn the admin's explicit-content access off first.
const db = new Database(path.resolve(import.meta.dir, '../fixtures/data/config/absdatabase.sqlite'), { readonly: true })
const itemIdOf = (title: string) => db.query<{ id: string }, [string]>('SELECT li.id FROM libraryItems li LEFT JOIN books b ON b.id = li.mediaId LEFT JOIN podcasts p ON p.id = li.mediaId WHERE coalesce(b.title, p.title) = ?').get(title)!.id
const [bookSolo, ebookOnly, podcast, book1] = [itemIdOf('Book Solo'), itemIdOf('Ebook Only'), itemIdOf('Fixture Podcast'), itemIdOf('Book 1')]
const adminId = db.query<{ id: string }, [string]>('SELECT id FROM users WHERE username = ?').get('admin')!.id
db.close()

const unknown = '00000000-0000-4000-8000-000000000000'
const nonAdmins: Actor[] = ['user', 'restricted', 'guest', 'tagged']
const batch = (name: string, body: unknown): ContractCase => ({ name: `tools: batch embed ${name}`, method: 'POST', path: '/api/tools/batch/embed-metadata', body, as: 'admin' })

export const cases: ContractCase[] = [
  ...nonAdmins.map((as): ContractCase => ({ name: `tools: encode as ${as} (403)`, method: 'POST', path: `/api/tools/item/${bookSolo}/encode-m4b`, as })),
  { name: 'tools: encode as anon (401)', method: 'POST', path: `/api/tools/item/${bookSolo}/encode-m4b`, as: 'anon' },
  { name: 'tools: cancel encode as user (403)', method: 'DELETE', path: `/api/tools/item/${bookSolo}/encode-m4b`, as: 'user' },
  { name: 'tools: embed as user (403)', method: 'POST', path: `/api/tools/item/${bookSolo}/embed-metadata`, as: 'user' },
  { name: 'tools: batch embed as user (403)', method: 'POST', path: '/api/tools/batch/embed-metadata', body: { libraryItemIds: [bookSolo] }, as: 'user' },
  { name: 'tools: encode with a malformed escape as user (400)', method: 'POST', path: '/api/tools/item/%E0/encode-m4b', as: 'user' },

  { name: 'tools: encode unknown item (404)', method: 'POST', path: `/api/tools/item/${unknown}/encode-m4b`, as: 'admin' },
  { name: 'tools: cancel encode unknown item (404)', method: 'DELETE', path: `/api/tools/item/${unknown}/encode-m4b`, as: 'admin' },
  { name: 'tools: embed unknown item (404)', method: 'POST', path: `/api/tools/item/${unknown}/embed-metadata`, as: 'admin' },
  { name: 'tools: encode a podcast (400)', method: 'POST', path: `/api/tools/item/${podcast}/encode-m4b`, as: 'admin' },
  { name: 'tools: encode a book without audio (400)', method: 'POST', path: `/api/tools/item/${ebookOnly}/encode-m4b`, as: 'admin' },
  { name: 'tools: cancel an encode that is not running (404)', method: 'DELETE', path: `/api/tools/item/${bookSolo}/encode-m4b`, as: 'admin' },
  { name: 'tools: embed a book without audio, forceEmbedChapters (400)', method: 'POST', path: `/api/tools/item/${ebookOnly}/embed-metadata?forceEmbedChapters=1`, as: 'admin' },
  { name: 'tools: embed a podcast (400)', method: 'POST', path: `/api/tools/item/${podcast}/embed-metadata`, as: 'admin' },

  batch('without ids', {}),
  batch('with no ids', { libraryItemIds: [] }),
  batch('with a number', { libraryItemIds: 5 }),
  batch('with an object', { libraryItemIds: {} }),
  // A string is walked character by character: the first, 'a', is not found.
  batch('with a string', { libraryItemIds: 'abc' }),
  batch('with an unknown id', { libraryItemIds: [unknown] }),
  batch('with a number id', { libraryItemIds: [5] }),
  batch('with a null id', { libraryItemIds: [null] }),
  batch('with a book without audio', { libraryItemIds: [ebookOnly] }),
  // Book Solo passes; the podcast stops the batch before any work starts.
  batch('with a valid book then a podcast', { libraryItemIds: [bookSolo, podcast] }),
  batch('with a valid book then an unknown id', { libraryItemIds: [bookSolo, unknown] }),

  // The admin may not see explicit content: Book Solo is hidden. 403 before any work starts.
  ...[
    { name: 'tools: embed a hidden item (403)', method: 'POST' as const, path: `/api/tools/item/${bookSolo}/embed-metadata`, body: undefined },
    { name: 'tools: encode a hidden item (403)', method: 'POST' as const, path: `/api/tools/item/${bookSolo}/encode-m4b`, body: undefined },
    { name: 'tools: batch embed with a hidden item (403)', method: 'POST' as const, path: '/api/tools/batch/embed-metadata', body: { libraryItemIds: [book1, bookSolo] } }
  ].map((c): ContractCase => ({
    ...c,
    as: 'admin',
    setup: [{ method: 'PATCH', path: `/api/users/${adminId}`, body: { permissions: { accessExplicitContent: false } }, as: 'root' }],
    pairGroup: 'tools: admin without explicit content'
  }))
]
