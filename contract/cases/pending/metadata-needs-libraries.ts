import { Database } from 'bun:sqlite'
import path from 'node:path'
import type { ContractCase } from '../../src/types'

/**
 * Pending (A7.2, A7.3): deleting a custom provider moves the libraries that use it to `google` (book provider) or `itunes`
 * (`CustomMetadataProviderController.js:80-93`). Pointing a library at the provider needs `PATCH /api/libraries/:id`
 * (area A1), which this branch does not have, so `setup` would fail on the new server. Move into `cases/providers.ts`
 * once A1 is merged. A unit test pins the fallback meanwhile (`server/test/metadata/custom-providers.test.ts`).
 */
const db = new Database(path.resolve(import.meta.dir, '../../fixtures/data/config/absdatabase.sqlite'), { readonly: true })
const providerId = db.query<{ id: string }, []>('SELECT id FROM customMetadataProviders').get()!.id
const libraryId = (name: string) => db.query<{ id: string }, [string]>('SELECT id FROM libraries WHERE name = ?').get(name)!.id
const books = libraryId('Books')
const podcasts = libraryId('Podcasts')
db.close()

/**
 * A7.3: match all on the book library. It uses the library's provider (google in the fixture), so `setup` points the library at
 * the stub provider first; the case compares the answer only, as the matching runs after it (its DB writes are unit-tested in
 * `server/test/metadata/quick-match.test.ts`). Move into `cases/match.ts` once A1 is merged.
 */
const stubProvider = [
  { method: 'POST' as const, path: '/api/custom-metadata-providers', as: 'admin' as const, body: { name: 'Stub', url: '{{stubOrigin}}/metadata', mediaType: 'book' } },
  { method: 'PATCH' as const, path: `/api/libraries/${books}`, as: 'admin' as const, body: { provider: 'custom-{{setup.0.provider.id}}' } }
]

export const cases: ContractCase[] = [
  {
    name: 'providers: delete falls back the libraries using it',
    method: 'DELETE',
    path: `/api/custom-metadata-providers/${providerId}`,
    as: 'admin',
    setup: [
      { method: 'PATCH', path: `/api/libraries/${books}`, as: 'admin', body: { provider: `custom-${providerId}` } },
      { method: 'PATCH', path: `/api/libraries/${podcasts}`, as: 'admin', body: { provider: `custom-${providerId}` } }
    ],
    mutates: true,
    dbTables: ['customMetadataProviders', 'libraries'],
    // PATCH stamps each library with the time of the request
    allow: ['/libraries/0/updatedAt', '/libraries/1/updatedAt']
  },
  { name: 'match: matchall on the book library answers 200 at once (admin)', method: 'GET', path: `/api/libraries/${books}/matchall`, as: 'admin', setup: stubProvider, mutates: true },
  { name: 'match: matchall on the book library (root)', method: 'GET', path: `/api/libraries/${books}/matchall`, as: 'root', setup: stubProvider, mutates: true }
]
