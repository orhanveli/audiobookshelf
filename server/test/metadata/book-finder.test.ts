import { describe, expect, test } from 'bun:test'
import { customMetadataProviders } from '../../src/db/schema'
import { createMetadataArea } from '../../src/areas/metadata'
import type { AppDeps } from '../../src/deps'
import { BookFinder } from '../../src/services/metadata/book-finder'
import type { Fetch } from '../../src/services/metadata/http'
import { Audnexus } from '../../src/services/metadata/providers/audnexus'
import type { LibraryItemExpanded } from '../../src/services/library-items'
import { BASE, logs, makeApp, PASSWORDS, useTempDir } from '../auth/helpers'
import { CUSTOM_PROVIDER, normalizeUrl, readRecording, readRecordingForPort, recordingFiles, replay } from './record'

useTempDir()

const json = (value: unknown) => JSON.stringify(value === undefined ? null : value)

async function appWithCustomProvider() {
  const made = await makeApp()
  const now = new Date()
  await made.deps.db.insert(customMetadataProviders).values({ ...CUSTOM_PROVIDER, name: 'Test', mediaType: 'book', createdAt: now, updatedAt: now })
  return made
}

const finderFor = (deps: AppDeps, fetch: Fetch) => new BookFinder({ db: deps.db, fetch, audnexus: new Audnexus(fetch) })

describe('BookFinder on scripted provider answers equals legacy (output and requests)', () => {
  for (const file of [...recordingFiles('book-finder'), ...recordingFiles('custom')]) {
    test(file, async () => {
      const { deps } = await appWithCustomProvider()
      const { call, requests, legacyOutput } = readRecordingForPort(file)
      const { fetch, urls } = replay(requests)
      const finder = finderFor(deps, fetch) as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>
      const output = await finder[call.method]!(...call.args)
      expect(json(output)).toBe(json(legacyOutput))
      // Provider requests that run one after the other keep legacy's order; Promise.all batches (author checks, ASIN lookups) may interleave.
      const sequential = (list: string[]) => list.map(normalizeUrl).filter((u) => !u.startsWith('https://api.audnex.us/'))
      expect(sequential(urls)).toEqual(sequential(requests.map((r) => r.url)))
      expect(urls.map(normalizeUrl).sort()).toEqual(requests.map((r) => normalizeUrl(r.url)).sort())
    })
  }

  test('google fuzzy fallbacks: the query sequence legacy sends, up to maxFuzzySearches', () => {
    const googleQueries = (file: string) =>
      readRecording(file)
        .requests.map((r) => r.url)
        .filter((u) => u.startsWith('https://www.googleapis.com/'))
        .map((u) => decodeURIComponent(new URL(u).search))
    expect(googleQueries('book-finder/google-fuzzy.json')).toEqual(['?q=intitle:The Way of Kings (Book 1) - Brandon Sanderson [64kbps] unabridged+inauthor:B. Sanderson', '?q=intitle:the way of kings+inauthor:brandon sanderson'])
    // first query + maxFuzzySearches (3)
    expect(googleQueries('book-finder/google-fuzzy-capped.json')).toHaveLength(4)
  })
})

// Upstream #5729: legacy drops the brackets and matches by title words.
describe('an ASIN in brackets in the title', () => {
  const RIGHT = 'B0DKB3FPZC'
  const OTHER = 'B0FM69NRJK'
  async function search(title: string, provider = 'audible', asin?: string, known = [RIGHT, OTHER]) {
    const { deps } = await makeApp()
    const urls: URL[] = []
    const fetch = (async (input: string) => {
      const url = new URL(input)
      urls.push(url)
      if (url.host.startsWith('api.audible')) return Response.json({ products: [{ asin: OTHER }] })
      const id = url.pathname.split('/').pop()!
      return known.includes(id) ? Response.json({ asin: id, title: id, runtimeLengthMin: 1 }) : new Response('{}', { status: 404 })
    }) as unknown as Fetch
    const books = await finderFor(deps, fetch).search(null, provider, title, '', undefined, asin)
    return { asins: books.map((book) => book.asin), lookups: urls.filter((url) => url.host === 'api.audnex.us' && url.pathname.startsWith('/books/')).map((url) => url.pathname.split('/').pop()) }
  }

  test('is looked up first with an Audible provider, in any region', async () => {
    const title = `A War in the Depths: Newly Summoned Demoness, Book 2 [${RIGHT}]`
    expect(await search(title)).toEqual({ asins: [RIGHT], lookups: [RIGHT] })
    expect((await search(title, 'audible.uk')).asins).toEqual([RIGHT])
    expect((await search(`[${RIGHT.toLowerCase()}] A War`)).asins).toEqual([RIGHT])
  })

  test('an asin sent with the request wins', async () => {
    expect((await search(`A War [${RIGHT}]`, 'audible', OTHER)).asins).toEqual([OTHER])
  })

  test('an unknown one is looked up once, then the title search runs', async () => {
    expect(await search('A War [B000000000]')).toEqual({ asins: [OTHER], lookups: ['B000000000', OTHER] })
  })

  test('other bracketed words are not looked up', async () => {
    for (const title of ['A War [UNABRIDGED]', 'A War [1234567890]', `A War [x${RIGHT}]`, `A War ${RIGHT}`, `A War(${RIGHT})`]) {
      expect((await search(title)).lookups).toEqual([OTHER])
    }
  })
})

describe('search routes', () => {
  /** App whose metadata area fetches through `answer` (url to JSON body, or undefined for a 404). */
  async function app(answer: (url: URL) => unknown, username: 'user' | 'restricted' = 'user') {
    const made = await appWithCustomProvider()
    const fetch = (async (input: string) => {
      const body = answer(new URL(input))
      return body === undefined ? new Response('{"error":"Book not found"}', { status: 404 }) : Response.json(body)
    }) as unknown as Fetch
    made.deps.areas.metadata = createMetadataArea(made.deps, fetch)
    const token = await (await made.app.request(`${BASE}/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username, password: PASSWORDS[username] }) })).json()
    const get = async (path: string) => {
      const res = await made.app.request(`${BASE}/api${path}`, { headers: { authorization: `Bearer ${token.user.accessToken}` } })
      return { status: res.status, body: await res.json() }
    }
    return { get, deps: made.deps }
  }

  test('chapters: invalid or missing ASIN and a bad region answer 200 { error }, missing chapters too', async () => {
    const { get } = await app((url) => (url.pathname === '/books/B016LN23CC/chapters' ? { asin: 'B016LN23CC', chapters: [{ title: 'One' }] } : undefined))
    expect(await get('/search/chapters?asin=nope')).toEqual({ status: 200, body: { error: 'Invalid ASIN', stringKey: 'MessageInvalidAsin' } })
    expect(await get('/search/chapters')).toEqual({ status: 200, body: { error: 'Invalid ASIN', stringKey: 'MessageInvalidAsin' } })
    expect(await get('/search/chapters?asin=nope&region=us&region=uk')).toEqual({ status: 200, body: { error: 'Invalid region', stringKey: 'MessageInvalidRegion' } })
    expect(await get('/search/chapters?asin=B000000000')).toEqual({ status: 200, body: { error: 'Chapters not found', stringKey: 'MessageChaptersNotFound' } })
    expect(await get('/search/chapters?asin=b016ln23cc&region=US')).toEqual({ status: 200, body: { asin: 'B016LN23CC', chapters: [{ title: 'One' }] } })
    expect(logs.error).toHaveBeenCalledWith(expect.any(String), '[SearchController] findChapters: Query parameter "asin" is invalid')
  })

  test('books: unknown item 404, array title 400, the item duration reaches audible confidence', async () => {
    const { get, deps } = await app((url) => {
      if (url.host === 'api.audible.com') return { products: [{ asin: 'B003P2WO5E' }] }
      if (url.pathname === '/books/B003P2WO5E') return { asin: 'B003P2WO5E', title: 'Book Solo', runtimeLengthMin: 1 }
      return undefined
    })
    expect(await get('/search/books?id=nope&title=x')).toEqual({ status: 404, body: { error: 'library item "nope" not found' } })
    expect(await get('/search/books?title=a&title=b')).toEqual({ status: 400, body: { error: 'Query parameter "title" is an array' } })
    expect(await get(`/search/books?title=${'x'.repeat(1001)}`)).toEqual({ status: 400, body: { error: 'Query parameter "title" is too long' } })
    expect(await get('/search/books')).toEqual({ status: 200, body: [] })
    const item = (await deps.libraryItems.findAllExpandedWhere({})).find((i) => i.title === 'Book Solo') as LibraryItemExpanded
    const { status, body } = await get(`/search/books?provider=audible&title=Book%20Solo&id=${item.id}`)
    expect(status).toBe(200)
    // Book Solo lasts 4 s and Audible says 1 min: under a minute apart, so the duration scores 1, not the 0.1 of a missing duration
    expect(body[0].matchConfidence).toBe(0.9999999999999999)
  })

  test('books: an id the user may not open answers 404 like a missing item (P2-R44; legacy answers it like a visible one)', async () => {
    const answer = () => undefined
    const { get, deps } = await app(answer, 'restricted')
    const item = (await deps.libraryItems.findAllExpandedWhere({})).find((i) => i.title === 'Book Solo') as LibraryItemExpanded
    expect(item.media.explicit).toBe(true)
    expect(await get(`/search/books?provider=custom-nope&title=a&id=${item.id}`)).toEqual({ status: 404, body: { error: `library item "${item.id}" not found` } })
    expect(logs.error).toHaveBeenCalledWith(expect.any(String), `[SearchController] findBooks: library item "${item.id}" not found`)
    // The same id for a user who may open it is found
    const visible = await (await app(answer)).get(`/search/books?provider=custom-nope&title=a&id=${item.id}`)
    expect(visible).toEqual({ status: 200, body: [] })
  })

  test('a provider that throws answers 500 { error: "Internal server error" }', async () => {
    const { get } = await app((url) => (url.host === 'api.audiobookcovers.com' ? { not: 'an array' } : undefined))
    expect(await get('/search/books?provider=audiobookcovers&title=x')).toEqual({ status: 500, body: { error: 'Internal server error' } })
    expect(logs.error).toHaveBeenCalledWith(expect.any(String), expect.stringContaining('[SearchController] findBooks: items.map is not a function'))
  })

  test('covers, podcast and author searches', async () => {
    const { get } = await app((url) => {
      if (url.host === 'itunes.apple.com') return { results: [{ collectionId: 1, collectionName: 'P', artworkUrl600: 'https://img.example/p.jpg', feedUrl: 'https://feed.example/rss' }] }
      if (url.pathname === '/authors' && url.searchParams.get('name') === 'Jane Austen') return [{ asin: 'B000AQ0842', name: 'Jane Austen' }]
      if (url.pathname === '/authors/B000AQ0842') return { asin: 'B000AQ0842', name: 'Jane Austen', description: 'Novelist', image: '' }
      if (url.host === 'custom.provider.test') return { matches: [{ cover: 'https://img.example/c.jpg' }] }
      return undefined
    })
    expect(await get('/search/covers')).toEqual({ status: 400, body: { error: 'Query parameter "title" is required' } })
    expect(await get('/search/covers?podcast=1&title=P')).toEqual({ status: 200, body: { results: ['https://img.example/p.jpg'] } })
    expect(await get(`/search/covers?provider=custom-${CUSTOM_PROVIDER.id}&title=P`)).toEqual({ status: 200, body: { results: ['https://img.example/c.jpg'] } })
    expect(await get('/search/podcast')).toEqual({ status: 400, body: { error: 'Query parameter "term" is required' } })
    const podcasts = await get('/search/podcast?term=P&country=gb')
    expect(podcasts.body[0].feedUrl).toBe('https://feed.example/rss')
    expect(await get('/search/authors')).toEqual({ status: 400, body: { error: 'Query parameter "q" is required' } })
    expect(await get('/search/authors?q=Jane%20Austen')).toEqual({ status: 200, body: { asin: 'B000AQ0842', description: 'Novelist', image: null, name: 'Jane Austen' } })
    expect(await get('/search/authors?q=Nobody')).toEqual({ status: 200, body: null })
  })
})
