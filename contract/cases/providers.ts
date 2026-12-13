import { Database } from 'bun:sqlite'
import path from 'node:path'
import type { Actor, ContractCase } from '../src/types'

// Ids come from the committed fixture so a rebuilt fixture keeps the cases valid.
const db = new Database(path.resolve(import.meta.dir, '../fixtures/data/config/absdatabase.sqlite'), { readonly: true })
const fixtureProviderId = db.query<{ id: string }, []>('SELECT id FROM customMetadataProviders').get()!.id
const libraryId = (name: string) => db.query<{ id: string }, [string]>('SELECT id FROM libraries WHERE name = ?').get(name)!.id
const booksLibrary = libraryId('Books')
const podcastsLibrary = libraryId('Podcasts')
db.close()

const actors: Actor[] = ['root', 'admin', 'user', 'restricted', 'guest', 'tagged', 'apikey', 'anon']
const PROVIDERS = '/api/custom-metadata-providers'

// A created provider has a random id and the time of the request on each server.
const createdAllow = ['/provider/id', '/provider/createdAt', '/provider/updatedAt', '/customMetadataProviders/1/id', '/customMetadataProviders/1/createdAt', '/customMetadataProviders/1/updatedAt']
const create = (name: string, body: unknown, as: Actor = 'admin'): ContractCase => ({
  name: `providers: create, ${name}`,
  method: 'POST',
  path: PROVIDERS,
  as,
  body,
  mutates: true,
  dbTables: ['customMetadataProviders'],
  allow: createdAllow
})
const valid = { name: 'New provider', url: 'https://provider.example.test/abs', mediaType: 'book', authHeaderValue: 'Bearer test-only' }

export const cases: ContractCase[] = [
  ...actors.map((as): ContractCase => ({ name: `providers: search/providers as ${as}`, method: 'GET', path: '/api/search/providers', as })),

  ...actors.map((as): ContractCase => ({ name: `providers: list as ${as}`, method: 'GET', path: PROVIDERS, as })),

  create('book provider', valid),
  create('podcast provider, empty auth header stored as null', { ...valid, mediaType: 'podcast', authHeaderValue: '' }),
  create('url kept as sent, not normalised', { ...valid, url: 'HTTP://Provider.Example.Test' }),
  // Sequelize accepts numbers and booleans for a STRING column: the response echoes them, the row stores their text
  create('number name, boolean media type and auth header', { name: 5, url: valid.url, mediaType: true, authHeaderValue: true }),
  create('as user (403)', valid, 'user'),
  create('missing name (400)', { ...valid, name: undefined }),
  create('empty name (400)', { ...valid, name: '' }),
  create('missing url (400)', { ...valid, url: undefined }),
  create('missing media type (400)', { ...valid, mediaType: undefined }),
  create('url not a URL (400)', { ...valid, url: 'not a url' }),
  create('url a number (400)', { ...valid, url: 5 }),
  create('no body (400)', undefined),

  { name: 'providers: delete the fixture provider', method: 'DELETE', path: `${PROVIDERS}/${fixtureProviderId}`, as: 'admin', mutates: true, dbTables: ['customMetadataProviders', 'libraries'] },
  { name: 'providers: delete as user (403)', method: 'DELETE', path: `${PROVIDERS}/${fixtureProviderId}`, as: 'user', mutates: true, dbTables: ['customMetadataProviders'] },
  { name: 'providers: delete unknown id as user (403 before the lookup)', method: 'DELETE', path: `${PROVIDERS}/nope`, as: 'user' },
  { name: 'providers: delete unknown id (404)', method: 'DELETE', path: `${PROVIDERS}/nope`, as: 'admin' },
  { name: 'providers: delete as anon', method: 'DELETE', path: `${PROVIDERS}/${fixtureProviderId}`, as: 'anon' },
  // Deleting a provider moves the libraries that use it to `google` (books) or `itunes` (podcasts): CustomMetadataProviderController.js:80-93
  {
    name: 'providers: delete falls back the libraries using it',
    method: 'DELETE',
    path: `${PROVIDERS}/${fixtureProviderId}`,
    as: 'admin',
    setup: [
      { method: 'PATCH', path: `/api/libraries/${booksLibrary}`, as: 'admin', body: { provider: `custom-${fixtureProviderId}` } },
      { method: 'PATCH', path: `/api/libraries/${podcastsLibrary}`, as: 'admin', body: { provider: `custom-${fixtureProviderId}` } }
    ],
    mutates: true,
    dbTables: ['customMetadataProviders', 'libraries'],
    // PATCH stamps each library with the time of the request
    allow: ['/libraries/0/updatedAt', '/libraries/1/updatedAt']
  }
]
