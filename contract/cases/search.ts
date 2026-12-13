import { Database } from 'bun:sqlite'
import path from 'node:path'
import type { Actor, ContractCase } from '../src/types'

// Ids come from the committed fixture so a rebuilt fixture keeps the cases valid.
const db = new Database(path.resolve(import.meta.dir, '../fixtures/data/config/absdatabase.sqlite'), { readonly: true })
const itemId = (title: string) => db.query<{ id: string }, [string]>('SELECT id FROM libraryItems WHERE title = ?').get(title)!.id
const book1 = itemId('Book 1') // tagged `adult`: hidden from `tagged`
const bookSolo = itemId('Book Solo') // explicit: hidden from `restricted`, `guest`, `tagged`
// The fixture's custom provider points at http://127.0.0.1:1/, which refuses connections on both servers.
const fixtureProvider = `custom-${db.query<{ id: string }, []>('SELECT id FROM customMetadataProviders').get()!.id}`
db.close()

const stubProviderSetup: ContractCase['setup'] = [{ method: 'POST', path: '/api/custom-metadata-providers', as: 'admin', body: { name: 'Stub', url: '{{stubOrigin}}/metadata', mediaType: 'book', authHeaderValue: 'Bearer stub-test-only' } }]

const actors: Actor[] = ['root', 'admin', 'user', 'restricted', 'guest', 'tagged', 'apikey', 'anon']
const get = (name: string, p: string, as: Actor = 'user'): ContractCase => ({ name: `search: ${name}`, method: 'GET', path: `/api${p}`, as })

// Every case stays off the network: built-in providers call public hosts, so only paths that answer before any request
// (validation, no title, an unknown custom provider) or the fixture provider's refused connection are compared.
export const cases: ContractCase[] = [
  // GET /search/books
  ...actors.map((as) => get(`books, unknown custom provider as ${as}`, '/search/books?provider=custom-nope&title=Book%201&author=Someone', as)),
  get('books, fixture custom provider unreachable', `/search/books?provider=${fixtureProvider}&title=Book%201&author=Someone`),
  // Legacy reads `title` with a '' default (not required): no title answers [] without a search.
  get('books, missing title', '/search/books'),
  get('books, unknown built-in provider and no title', '/search/books?provider=nope'),
  get('books, title array (400)', '/search/books?title=a&title=b'),
  get('books, title[] (400)', '/search/books?provider=custom-nope&title[]=a'),
  get('books, provider array (400)', '/search/books?provider=custom-nope&provider=google&title=a'),
  get('books, author too long (400)', `/search/books?provider=custom-nope&title=a&author=${'x'.repeat(1001)}`),
  get('books, unknown item id (404)', '/search/books?provider=custom-nope&title=a&id=nope'),
  get('books, id array (400)', '/search/books?provider=custom-nope&title=a&id=x&id=y'),
  get('books, item id', `/search/books?provider=custom-nope&title=a&id=${bookSolo}`),
  // An id the user may not open answers 404 here and 200 in legacy (P2-R44): cases in pending/metadata-permission-fixes.ts.

  // GET /search/covers
  ...actors.map((as) => get(`covers, unknown custom provider as ${as}`, '/search/covers?provider=custom-nope&title=Book%201', as)),
  get('covers, fixture custom provider unreachable', `/search/covers?provider=${fixtureProvider}&title=Book%201&author=Someone`),
  get('covers, missing title (400)', '/search/covers?provider=custom-nope'),
  get('covers, title array (400)', '/search/covers?provider=custom-nope&title=a&title=b'),
  get('covers, title too long (400)', `/search/covers?provider=custom-nope&title=${'x'.repeat(1001)}`),
  get('covers, provider array (400)', '/search/covers?provider=a&provider=b&title=x'),

  // GET /search/podcast
  ...actors.map((as) => get(`podcast, missing term (400) as ${as}`, '/search/podcast', as)),
  get('podcast, term array (400)', '/search/podcast?term=a&term=b'),
  get('podcast, country array (400)', '/search/podcast?term=a&country=us&country=gb'),

  // GET /search/authors
  ...actors.map((as) => get(`authors, missing q (400) as ${as}`, '/search/authors', as)),
  get('authors, q array (400)', '/search/authors?q=a&q=b'),
  get('authors, q too long (400)', `/search/authors?q=${'x'.repeat(1001)}`),

  // GET /search/chapters: validation errors answer 200 { error, stringKey }
  ...actors.map((as) => get(`chapters, malformed ASIN as ${as}`, '/search/chapters?asin=not-an-asin', as)),
  get('chapters, missing ASIN', '/search/chapters'),
  get('chapters, ASIN array', '/search/chapters?asin=B000000000&asin=B000000001'),
  get('chapters, ASIN too long', `/search/chapters?asin=${'x'.repeat(1001)}`),
  // Region is read before the ASIN is checked: a bad region wins over a malformed ASIN.
  get('chapters, bad region (array)', '/search/chapters?asin=B000000000&region=us&region=uk'),
  get('chapters, bad region and malformed ASIN', '/search/chapters?asin=nope&region[]=us'),
  get('chapters, region too long', `/search/chapters?asin=B000000000&region=${'x'.repeat(1001)}`),
  get('chapters, lower-case malformed ASIN', '/search/chapters?asin=b00000000'),

  // A custom provider created in setup at the stub (`contract/stubs/metadata.ts`, which echoes what it was sent); its random id
  // comes from each server's own setup answer. One pair for the three: each setup adds its own provider.
  ...(
    [
      ['books from the stub provider', '/search/books?provider=custom-{{setup.0.provider.id}}&title=Stub%20Book&author=Stub%20Author', 'user'],
      ['books from the stub provider, no author', '/search/books?provider=custom-{{setup.0.provider.id}}&title=Stub%20Book', 'tagged'],
      // findCovers passes its options object as the isbn, so the stub sees isbn=[object Object] (legacy bug, porting/metadata.md)
      ['covers from the stub provider', '/search/covers?provider=custom-{{setup.0.provider.id}}&title=Stub%20Book', 'user']
    ] as const
  ).map(([name, p, as]): ContractCase => ({ ...get(name, p, as), setup: stubProviderSetup, pairGroup: 'search-stub-provider' }))
]
