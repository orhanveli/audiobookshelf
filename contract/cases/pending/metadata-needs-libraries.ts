import { Database } from 'bun:sqlite'
import path from 'node:path'
import type { ContractCase } from '../../src/types'

/**
 * Pending (A7.2): deleting a custom provider moves the libraries that use it to `google` (book provider) or `itunes`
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
  }
]
