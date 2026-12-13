import type { ContractCase } from '../../src/types'

/**
 * Pending (A7.1): search through a custom provider at `{{stubOrigin}}/metadata` (`contract/stubs/metadata.ts`).
 * Blocked on two things, both outside A7.1: the provider has to be created in `setup` with
 * `POST /api/custom-metadata-providers` (A7.2's route), and each server gives it a random id, which the case path
 * (`provider=custom-<id>`) cannot name; the harness has no way to carry a value from a `setup` response into the case.
 * `<PROVIDER>` below stands for that id. Move these into `cases/search.ts` once both exist.
 */
const setup: ContractCase['setup'] = [{ method: 'POST', path: '/api/custom-metadata-providers', as: 'admin', body: { name: 'Stub', url: '{{stubOrigin}}/metadata', mediaType: 'book', authHeaderValue: 'Bearer stub-test-only' } }]

export const cases: ContractCase[] = [
  { name: 'search: books from the stub provider', method: 'GET', path: '/api/search/books?provider=custom-<PROVIDER>&title=Stub%20Book&author=Stub%20Author', as: 'user', setup },
  { name: 'search: books from the stub provider, no author', method: 'GET', path: '/api/search/books?provider=custom-<PROVIDER>&title=Stub%20Book', as: 'tagged', setup },
  // findCovers passes its options object as the isbn, so the stub sees isbn=[object Object] (legacy bug, porting/metadata.md)
  { name: 'search: covers from the stub provider', method: 'GET', path: '/api/search/covers?provider=custom-<PROVIDER>&title=Stub%20Book', as: 'user', setup }
]
