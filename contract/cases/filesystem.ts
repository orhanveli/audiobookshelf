import { Database } from 'bun:sqlite'
import path from 'node:path'
import type { Actor, ContractCase } from '../src/types'

// `restricted` may only open the Books library.
const db = new Database(path.resolve(import.meta.dir, '../fixtures/data/config/absdatabase.sqlite'), { readonly: true })
const restrictedId = db.query<{ id: string }, [string]>('SELECT id FROM users WHERE username = ?').get('restricted')!.id
db.close()

// Library folders are `<media>/books` and `<media>/podcasts`; `{{media}}` is the media root both servers share in the read-only pair.

const fs = (query: string, as: Actor = 'admin'): ContractCase => ({ name: '', method: 'GET', path: `/api/filesystem${query}`, as })
const exists = (body: unknown, as: Actor = 'admin'): ContractCase => ({ name: '', method: 'POST', path: '/api/filesystem/pathexists', body, as })
const books = '{{media}}/books'

export const cases: ContractCase[] = [
  // No path: the root directory of the machine both servers run on.
  { ...fs(''), name: 'filesystem: root as admin' },
  { ...fs('?path={{media}}&level=1'), name: 'filesystem: media root, level 1' },
  { ...fs('?path={{media}}/books&level=abc', 'root'), name: 'filesystem: books folder, level not a number' },
  { ...fs('?path=relative/dir'), name: 'filesystem: relative path (400)' },
  { ...fs('?path={{media}}/missing'), name: 'filesystem: missing path (400)' },
  { ...fs('?path={{media}}/books/Author%20Two/Book%20Solo/cover.jpg'), name: 'filesystem: a file, not a directory' },
  { ...fs('', 'apikey'), name: 'filesystem: root as apikey' },
  ...(['user', 'restricted', 'guest', 'tagged'] as const).map((as): ContractCase => ({ ...fs('', as), name: `filesystem: as ${as} (403)` })),
  { ...fs('', 'anon'), name: 'filesystem: as anon (401)' },

  // POST /filesystem/pathexists: upload permission, then the library folder, then the path.
  { ...exists({ directory: 'Author Two/Book Solo', folderPath: books }), name: 'filesystem: pathexists existing directory' },
  { ...exists({ directory: 'Author Two/New Book', folderPath: books }), name: 'filesystem: pathexists missing directory' },
  // Inside an existing library item: exists, with its title (issue #4146).
  { ...exists({ directory: 'Author Two/Book Solo/Disc 1', folderPath: books }, 'root'), name: 'filesystem: pathexists inside a library item' },
  { ...exists({ directory: '../podcasts', folderPath: books }), name: 'filesystem: pathexists outside the folder (400)' },
  { ...exists({ directory: 'x', folderPath: '{{media}}/nope' }), name: 'filesystem: pathexists unknown folder (404)' },
  { ...exists({ directory: '', folderPath: books }), name: 'filesystem: pathexists empty directory (400)' },
  { ...exists({ directory: ['x'], folderPath: books }), name: 'filesystem: pathexists directory not a string (400)' },
  { ...exists({ directory: 'x' }), name: 'filesystem: pathexists missing folderPath (400)' },
  { ...exists({ directory: 'x', folderPath: books }, 'user'), name: 'filesystem: pathexists without upload permission (403)' },
  { ...exists({ directory: 'x', folderPath: books }, 'apikey'), name: 'filesystem: pathexists as apikey' },
  // Upload permission but no access to the Podcasts library: 403 after the folder lookup.
  {
    ...exists({ directory: 'x', folderPath: '{{media}}/podcasts' }, 'restricted'),
    name: 'filesystem: pathexists in a library the user cannot open (403)',
    setup: [{ method: 'PATCH', path: `/api/users/${restrictedId}`, body: { permissions: { upload: true } }, as: 'admin' }],
    pairGroup: 'filesystem: restricted uploader'
  },
  { ...exists({ directory: 'Author Two/Book Solo', folderPath: books }, 'restricted'), name: 'filesystem: pathexists in an open library as a restricted uploader', pairGroup: 'filesystem: restricted uploader' }
]
