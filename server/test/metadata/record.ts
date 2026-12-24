/**
 * Records provider responses and legacy's output for them: `server/test/fixtures/providers/<provider>/<case>.json`.
 *
 *   bun server/test/metadata/record.ts            replay: re-run legacy on the committed recordings, rewrite `legacyOutput`
 *   bun server/test/metadata/record.ts --record   call the real hosts (once), then as above
 *   --only <text>                                 just the cases whose file name contains <text>
 *
 * Needs `scripts/fetch-legacy.sh && cd legacy && npm ci`. Legacy runs with its own axios 0.27 (URL building, JSON parsing, status checks); only the
 * adapter is swapped, to one that serves (or records) each request. `providers.test.ts` and `book-finder.test.ts` run the
 * new modules on the same recordings and compare with `legacyOutput`. Finder scenarios (`book-finder/*`, `custom/*`) use
 * scripted answers (`SCENARIOS`), never the network. Scraped pages are cut to what their parser reads (`trimBody`); recordings
 * must hold no personal data, so only public catalogue entries are searched.
 */
import { mkdirSync, readFileSync, readdirSync, writeFileSync, existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'

export interface RecordedResponse {
  url: string
  status: number
  contentType: string
  body: string
}
export interface Recording {
  /** What to call on the legacy and new module: `<provider>.<method>(...args)`. */
  call: { provider: string; method: string; args: unknown[] }
  /** Every request in the order legacy sent it. */
  requests: RecordedResponse[]
  legacyOutput: unknown
}

export const FIXTURES = join(import.meta.dir, '../fixtures/providers')
const LEGACY = join(import.meta.dir, '../../../legacy')
/** The custom provider row legacy and the new adapter look up in recordings (`custom/*`). */
export const CUSTOM_PROVIDER = { id: '6b0f5a6e-3c1d-4c55-9a7e-2f1c4d3b9a01', url: 'https://custom.provider.test/abs', authHeaderValue: 'Bearer test-only' }

/** Normalized like `fetch` normalizes it, so legacy's and the new module's URL strings compare. */
export const normalizeUrl = (url: string) => new URL(url).href

const LD_JSON = /<script[^>]*application\/ld\+json[^>]*>[\s\S]*?<\/script>/g
/** Per scraped page: the fragments its parser reads (the parser's own patterns), so recordings stay small. */
const KEEP: Array<[RegExp, RegExp[]]> = [
  [/^https:\/\/www\.dr\.com\.tr\/search/, [/href=['"]\/kitap\/[^'"]+urunno=\d+['"]/g]],
  [/^https:\/\/www\.dr\.com\.tr\/kitap\//, [LD_JSON]],
  [/^https:\/\/www\.kitapyurdu\.com\/index\.php/, [/class="ky-product-labels"[\s\S]*?class="ky-product-rating"/g]],
  [/^https:\/\/www\.kitapyurdu\.com\/kitap\//, [LD_JSON, /ky-pd-attributes__label">[\s\S]*?<\/span>\s*<span class="ky-pd-attributes__value">[\s\S]*?<\/span>/g, /<a class="ky-pd-heading__author\s*" href="[^"]*\/yazar\/[^"]*">[\s\S]*?<\/a>/g, /ky-pd-about__description-content">[\s\S]*?<\/span>\s*<\/span>/g]]
]

/** Keeps only the parser's fragments of a scraped page (idempotent, so replays re-trim safely); other bodies as sent. */
/** Identifiers a provider echoes in an error body (Google's quota errors name the caller's GCP project): never recorded. */
const scrubBody = (body: string): string => body.replace(/project_number:\d+/g, 'project_number:<PROJECT>').replace(/projects\/\d+/g, 'projects/<PROJECT>')

function trimBody(url: string, contentType: string, body: string): string {
  const rule = KEEP.find(([host]) => host.test(url))
  // Only scraped HTML pages are cut; a JSON answer is kept whole.
  if (!rule || contentType.startsWith('application/json')) return body
  return rule[1].flatMap((re) => [...body.matchAll(re)].map((m) => m[0])).join('\n')
}

interface Case {
  file: string
  call: Recording['call']
}

// One title/author per provider and an empty result. Public-domain or classic catalogue titles only.
const EMPTY = 'qzxv wprtk blorft'
const CASES: Case[] = [
  // Keyless Google Books answers 429 (quota 0) from the recording host; its parsing is in the scripted `google/scripted.json`.
  { file: 'google/rate-limited.json', call: { provider: 'GoogleBooks', method: 'search', args: ['Pride and Prejudice', 'Jane Austen'] } },
  { file: 'audible/search.json', call: { provider: 'Audible', method: 'search', args: ['Pride and Prejudice', 'Jane Austen', undefined, ''] } },
  { file: 'audible/region-uk.json', call: { provider: 'Audible', method: 'search', args: ['Emma', 'Jane Austen', undefined, 'uk'] } },
  { file: 'audible/empty.json', call: { provider: 'Audible', method: 'search', args: [EMPTY, '', undefined, ''] } },
  { file: 'audnexus/author-by-name.json', call: { provider: 'Audnexus', method: 'findAuthorByName', args: ['Jane Austen', undefined, 3] } },
  { file: 'audnexus/author-by-name-empty.json', call: { provider: 'Audnexus', method: 'findAuthorByName', args: [EMPTY, undefined, 3] } },
  { file: 'audnexus/chapters.json', call: { provider: 'Audnexus', method: 'getChaptersByASIN', args: ['B016LN23CC', 'us'] } },
  { file: 'audnexus/chapters-missing.json', call: { provider: 'Audnexus', method: 'getChaptersByASIN', args: ['B000000000', 'us'] } },
  { file: 'audiobookcovers/search.json', call: { provider: 'AudiobookCovers', method: 'search', args: ['Pride and Prejudice'] } },
  // The service ranks covers by similarity, so even a nonsense query answers covers; its empty answers are scripted below.
  { file: 'audiobookcovers/nonsense-query.json', call: { provider: 'AudiobookCovers', method: 'search', args: [EMPTY] } },
  { file: 'fantlab/search.json', call: { provider: 'FantLab', method: 'search', args: ['Пикник на обочине', 'Стругацкий'] } },
  { file: 'fantlab/empty.json', call: { provider: 'FantLab', method: 'search', args: [EMPTY, ''] } },
  { file: 'itunes/audiobooks.json', call: { provider: 'iTunes', method: 'searchAudiobooks', args: ['Pride and Prejudice'] } },
  { file: 'itunes/podcasts.json', call: { provider: 'iTunes', method: 'searchPodcasts', args: ['history', { country: 'us' }] } },
  { file: 'itunes/empty.json', call: { provider: 'iTunes', method: 'searchAudiobooks', args: [EMPTY] } },
  { file: 'openlibrary/search-title.json', call: { provider: 'OpenLibrary', method: 'searchTitle', args: ['Sense and Sensibility and Sea Monsters'] } },
  { file: 'openlibrary/empty.json', call: { provider: 'OpenLibrary', method: 'searchTitle', args: [EMPTY] } },
  { file: 'storytel/search.json', call: { provider: 'Storytel', method: 'search', args: ['Kürk Mantolu Madonna', 'Sabahattin Ali', 'tr'] } },
  { file: 'storytel/empty.json', call: { provider: 'Storytel', method: 'search', args: [EMPTY, '', 'se'] } },
  { file: 'dr/search.json', call: { provider: 'DR', method: 'search', args: ['Kürk Mantolu Madonna', 'Sabahattin Ali'] } },
  { file: 'dr/empty.json', call: { provider: 'DR', method: 'search', args: [EMPTY, ''] } },
  { file: 'kitapyurdu/search.json', call: { provider: 'Kitapyurdu', method: 'search', args: ['Kürk Mantolu Madonna', 'Sabahattin Ali'] } },
  { file: 'kitapyurdu/empty.json', call: { provider: 'Kitapyurdu', method: 'search', args: [EMPTY, ''] } },
  // MusicBrainz answers 403 to clients that do not identify themselves (legacy's User-Agent never reaches it); see `musicbrainz/scripted.json`.
  { file: 'musicbrainz/forbidden.json', call: { provider: 'MusicBrainz', method: 'searchTrack', args: [{ artist: 'Ludwig van Beethoven', title: 'Für Elise', limit: 2 }] } }
]

type Transport = (url: string, headers: Record<string, string>) => Promise<Omit<RecordedResponse, 'url'>>

const legacyRequire = createRequire(join(LEGACY, 'server/index.js'))

/** Points legacy's axios at `transport` and returns the requests it made. */
function useTransport(transport: Transport): RecordedResponse[] {
  const axios = legacyRequire('axios')
  const buildFullPath = legacyRequire('axios/lib/core/buildFullPath')
  const buildURL = legacyRequire('axios/lib/helpers/buildURL')
  const settle = legacyRequire('axios/lib/core/settle')
  const sent: RecordedResponse[] = []
  axios.defaults.adapter = (config: Record<string, any>) =>
    new Promise((resolve, reject) => {
      const url = buildURL(buildFullPath(config.baseURL, config.url), config.params, config.paramsSerializer)
      const headers: Record<string, string> = {}
      for (const [k, v] of Object.entries(config.headers ?? {})) if (typeof v === 'string') headers[k] = v
      transport(url, headers).then((answer) => {
        const res = { ...answer, body: scrubBody(trimBody(url, answer.contentType, answer.body)) }
        sent.push({ url, ...res })
        const responseHeaders: Record<string, string> = { 'content-type': res.contentType }
        settle(resolve, reject, { data: res.body, status: res.status, statusText: '', headers: responseHeaders, config, request: {} })
      }, reject)
    })
  return sent
}

/** Serves `requests` by URL, each at most once, in any order. Unknown URLs answer 404 (and fail the caller's URL check). */
export function replay(requests: RecordedResponse[]): { fetch: typeof fetch; urls: string[] } {
  const left = [...requests]
  const urls: string[] = []
  const fetchFn = (async (input: string | URL | Request) => {
    const url = normalizeUrl(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url)
    urls.push(url)
    const i = left.findIndex((r) => normalizeUrl(r.url) === url)
    if (i === -1) return new Response('not recorded', { status: 404 })
    const [r] = left.splice(i, 1)
    return new Response(r!.body, { status: r!.status, headers: { 'content-type': r!.contentType } })
  }) as typeof fetch
  return { fetch: fetchFn, urls }
}

const replayTransport =
  (requests: RecordedResponse[]): Transport =>
  async (url) => {
    const r = requests.find((q) => normalizeUrl(q.url) === normalizeUrl(url) && !(q as { used?: boolean }).used)
    if (!r) return { status: 404, contentType: 'text/plain', body: 'not recorded' }
    ;(r as { used?: boolean }).used = true
    return { status: r.status, contentType: r.contentType, body: r.body }
  }

const networkTransport: Transport = async (url, headers) => {
  // axios 0.27 sends this User-Agent; some hosts (MusicBrainz) answer by it.
  const res = await fetch(url, { headers: { 'User-Agent': 'axios/0.27.2', Accept: 'application/json, text/plain, */*', ...headers } })
  const contentType = res.headers.get('content-type') ?? ''
  return { status: res.status, contentType, body: await res.text() }
}

/** Legacy provider instance by class name (Audnexus is a singleton there too). */
function legacyProvider(name: string): Record<string, (...args: unknown[]) => unknown> {
  const file = { GoogleBooks: 'GoogleBooks', Audible: 'Audible', Audnexus: 'Audnexus', AudiobookCovers: 'AudiobookCovers', FantLab: 'FantLab', iTunes: 'iTunes', OpenLibrary: 'OpenLibrary', Storytel: 'Storytel', DR: 'DR', Kitapyurdu: 'Kitapyurdu', MusicBrainz: 'MusicBrainz', CustomProviderAdapter: 'CustomProviderAdapter' }[name]
  if (!file) throw new Error(`unknown provider ${name}`)
  const Cls = legacyRequire(join(LEGACY, `server/providers/${file}.js`))
  return new Cls()
}

/** Legacy `Database.customMetadataProviderModel.findByPk`, serving `CUSTOM_PROVIDER` only. */
function stubLegacyDatabase(): void {
  const Database = legacyRequire(join(LEGACY, 'server/Database.js'))
  Database.sequelize = { models: { customMetadataProvider: { findByPk: async (id: string) => (id === CUSTOM_PROVIDER.id ? { ...CUSTOM_PROVIDER } : null) } } }
}

/** JSON round trip: what the response body (and the comparison) sees. */
const asJson = (value: unknown) => (value === undefined ? null : JSON.parse(JSON.stringify(value)))

export async function runLegacy(call: Recording['call'], transport: Transport): Promise<{ output: unknown; requests: RecordedResponse[] }> {
  const requests = useTransport(transport)
  stubLegacyDatabase()
  const target = call.provider === 'BookFinder' ? legacyRequire(join(LEGACY, 'server/finders/BookFinder.js')) : legacyProvider(call.provider)
  const output = await target[call.method]!(...call.args)
  return { output: asJson(output), requests }
}

/** Scripted answers for the finder scenarios and the custom provider: no network. */
export type Script = (url: string, headers: Record<string, string>) => { status?: number; body: unknown } | undefined
const scripted =
  (script: Script): Transport =>
  async (url, headers) => {
    const r = script(url, headers)
    if (!r) return { status: 404, contentType: 'application/json', body: '{"error":"not found"}' }
    return { status: r.status ?? 200, contentType: 'application/json', body: JSON.stringify(r.body) }
  }

interface Scenario {
  file: string
  call: Recording['call']
  script: Script
}

const googleBook = (title: string, authors: string[]) => ({
  id: `g-${title}`,
  volumeInfo: { title, authors, publisher: 'Pub', publisherDate: '2010-01-01', description: '<p>About <b>it</b><script>x</script></p>', industryIdentifiers: [{ type: 'ISBN_10', identifier: '0000000000' }], categories: ['Fiction'], imageLinks: { smallThumbnail: 'http://books.example/s.jpg', thumbnail: 'http://books.example/t.jpg' } }
})
const audnexusBook = (asin: string, title: string, runtimeLengthMin: number, author = 'Brandon Sanderson') => ({
  asin,
  title,
  subtitle: 'The Stormlight Archive',
  authors: [{ name: author }],
  narrators: [{ name: 'Michael Kramer' }, { name: 'Kate Reading' }],
  publisherName: 'Macmillan Audio',
  summary: '<p>Epic</p>',
  releaseDate: '2010-08-31',
  image: `https://img.example/${asin}.jpg`,
  genres: [
    { type: 'genre', name: 'Fantasy' },
    { type: 'tag', name: 'Epic' },
    { type: 'tag', name: 'Epic' }
  ],
  seriesPrimary: { name: 'The Stormlight Archive', position: 'Book 1' },
  language: 'english',
  runtimeLengthMin,
  formatType: 'unabridged',
  region: 'us',
  rating: '4.8',
  isAdult: false
})

const SCENARIOS: Scenario[] = [
  {
    // First query and the first fuzzy candidates find nothing; the transformed title with the validated author does.
    file: 'book-finder/google-fuzzy.json',
    call: { provider: 'BookFinder', method: 'search', args: [null, 'google', 'The Way of Kings (Book 1) - Brandon Sanderson [64kbps] unabridged', 'B. Sanderson', undefined, undefined, {}] },
    script: (url) => {
      const u = new URL(url)
      if (u.host === 'api.audnex.us' && u.pathname === '/authors') {
        return { body: (u.searchParams.get('name') ?? '').includes('sanderson') ? [{ asin: 'B001IGFHW6', name: 'Brandon Sanderson' }] : [] }
      }
      if (u.host === 'www.googleapis.com') {
        return { body: url.includes('intitle:the%20way%20of%20kings+inauthor:brandon%20sanderson') ? { items: [googleBook('The Way of Kings', ['Brandon Sanderson'])] } : {} }
      }
      return undefined
    }
  },
  {
    // Nothing is ever found: the fuzzy loop stops after maxFuzzySearches queries.
    file: 'book-finder/google-fuzzy-capped.json',
    call: { provider: 'BookFinder', method: 'search', args: [null, 'google', 'Mistborn - The Final Empire_Brandon Sanderson', 'Brandon Sanderson, Michael Kramer', undefined, undefined, { maxFuzzySearches: 3 }] },
    script: (url) => {
      const u = new URL(url)
      if (u.host === 'api.audnex.us')
        return {
          body: [
            { asin: 'B001IGFHW6', name: 'Brandon Sanderson' },
            { asin: 'B000APZOQA', name: 'Michael Kramer' }
          ]
        }
      if (u.host === 'www.googleapis.com') return { body: {} }
      return undefined
    }
  },
  {
    // An unknown provider falls back to google; maxFuzzySearches 0 means no fuzzy search.
    file: 'book-finder/unknown-provider.json',
    call: { provider: 'BookFinder', method: 'search', args: [null, 'nope', 'Elantris', 'Brandon Sanderson', undefined, undefined, { maxFuzzySearches: 0 }] },
    script: (url) => (new URL(url).host === 'www.googleapis.com' ? { body: { items: [googleBook('Elantris', ['Brandon Sanderson'])] } } : undefined)
  },
  {
    // Audible with a library item: matchConfidence on each result, sorted by distance to the item's duration.
    file: 'book-finder/audible-confidence.json',
    call: { provider: 'BookFinder', method: 'search', args: [{ media: { duration: 45 * 3600 + 30 * 60 } }, 'audible', 'The Way of Kings: The Stormlight Archive', 'Brandon Sanderson', undefined, undefined, {}] },
    script: (url) => {
      const u = new URL(url)
      if (u.host === 'api.audible.com') return { body: { products: [{ asin: 'B003P2WO5E' }, { asin: 'B00IPCR5TQ' }, { asin: 'B0000NOPE0' }] } }
      if (u.pathname === '/books/B003P2WO5E') return { body: audnexusBook('B003P2WO5E', 'The Way of Kings', 2734) }
      if (u.pathname === '/books/B00IPCR5TQ') return { body: audnexusBook('B00IPCR5TQ', 'Words of Radiance', 2890, 'Brandon Sanderson, Kate Reading') }
      return undefined
    }
  },
  {
    // An ASIN as the title: one lookup, confidence 1.
    file: 'book-finder/audible-asin-title.json',
    call: { provider: 'BookFinder', method: 'search', args: [{ media: { duration: 3600 } }, 'audible.uk', 'b003p2wo5e', '', undefined, undefined, {}] },
    script: (url) => (new URL(url).pathname === '/books/B003P2WO5E' ? { body: audnexusBook('B003P2WO5E', 'The Way of Kings', 2734) } : undefined)
  },
  {
    // openlibrary: legacy's distance filter fields stay on each result; sorted by totalDistance.
    file: 'book-finder/openlibrary-filter.json',
    call: { provider: 'BookFinder', method: 'search', args: [null, 'openlibrary', 'Elantris', 'Brandon Sanderson', undefined, undefined, { titleDistance: 2, authorDistance: 3 }] },
    script: (url) => {
      const u = new URL(url)
      if (u.pathname === '//search.json') {
        return {
          body: {
            docs: [
              { key: '/works/OL1W', title: 'Elantris (Tenth Anniversary)', author_name: ['Brandon Sanderson'], first_publish_year: 2005, cover_edition_key: 'OL1M' },
              { key: '/works/OL2W', title: 'Elantri', author_name: ['B. Sanderson'] },
              { key: '/works/OL3W', title: 'Warbreaker', author_name: ['Brandon Sanderson'] },
              { key: '/works/OL4W', title: 'Elantris', author_name: ['Someone Else Entirely'] }
            ]
          }
        }
      }
      if (u.pathname === '//works/OL1W.json') return { body: { covers: [123, -1], first_publish_date: '2005-04-21', description: { value: 'A city' } } }
      if (u.pathname === '//works/OL2W.json') return { body: { first_publish_date: 'May 2006', description: 'Plain' } }
      if (u.pathname === '//works/OL3W.json') return { body: {} }
      return undefined // OL4W: works request fails, legacy keeps the error fields
    }
  },
  {
    // Covers from the "best" providers; findCovers hands its options to search as the isbn (legacy bug, ported).
    file: 'book-finder/covers-best.json',
    call: { provider: 'BookFinder', method: 'findCovers', args: ['best', 'Elantris', 'Brandon Sanderson', { maxFuzzySearches: 0 }] },
    script: (url) => {
      const u = new URL(url)
      if (u.host === 'www.googleapis.com') return { body: { items: [googleBook('Elantris', ['Brandon Sanderson'])] } }
      if (u.host === 'api.fantlab.ru' && u.pathname === '/search-works')
        return {
          body: [
            { work_id: 7, work_type_id: 1 },
            { work_id: 8, work_type_id: 12 }
          ]
        }
      if (u.pathname === '/work/7/extended') return { body: { authors: [{ name: ' Brandon Sanderson ' }], work_id: 7, work_name: 'Elantris', work_year: 2005, image: '/images/w7', editions_blocks: { 10: { list: [{ edition_id: 70, isbn: '978-0' }] } } } }
      if (u.pathname === '/edition/70') return { body: { image: '/images/e70' } }
      if (u.host === 'api.audible.com') return { body: { products: [{ asin: 'B003P2WO5E' }] } }
      if (u.pathname === '/books/B003P2WO5E') return { body: audnexusBook('B003P2WO5E', 'Elantris', 1200) }
      // google's second search for fuzzy candidates never happens (maxFuzzySearches is not passed through)
      return undefined
    }
  },
  {
    // A custom provider: legacy's field validation, the auth header, and the options-as-isbn bug through findCovers.
    file: 'custom/search.json',
    call: { provider: 'BookFinder', method: 'search', args: [null, `custom-${CUSTOM_PROVIDER.id}`, 'Elantris', 'Brandon Sanderson', '9780765350374', undefined, {}] },
    script: (url, headers) => {
      if (!url.startsWith(`${CUSTOM_PROVIDER.url}/search?`) || headers.Authorization !== CUSTOM_PROVIDER.authHeaderValue) return undefined
      return {
        body: {
          matches: [
            {
              title: 'Elantris',
              subtitle: 42,
              author: ['Brandon', 'Sanderson'],
              narrator: [{ x: 1 }],
              publisher: 'Tor',
              publishedYear: 2005,
              description: '<p>Hi<script>x()</script></p>',
              cover: 'https://img.example/e.jpg',
              isbn: 9780765350374,
              asin: 'B0000ASIN0',
              genres: ' Fantasy, ,Epic,Fantasy',
              tags: ['a', ' b ', 'a', ''],
              series: [{ series: 'Elantris', sequence: 1 }, { series: 5 }, { series: 'X', sequence: { n: 1 } }],
              language: 'English',
              duration: '1200'
            },
            { title: 'Bare', duration: null, genres: [1, 2], tags: '', series: [] },
            { duration: [], description: 7, extra: 'dropped' }
          ]
        }
      }
    }
  },
  { file: 'custom/covers.json', call: { provider: 'BookFinder', method: 'findCovers', args: [`custom-${CUSTOM_PROVIDER.id}`, 'Elantris', '', {}] }, script: (url) => (url.startsWith(`${CUSTOM_PROVIDER.url}/search?`) ? { body: { matches: [{ title: 'Elantris', cover: 'https://img.example/e.jpg' }, { cover: 'https://img.example/e.jpg' }] } } : undefined) },
  { file: 'custom/malformed.json', call: { provider: 'BookFinder', method: 'search', args: [null, `custom-${CUSTOM_PROVIDER.id}`, 'Elantris', '', undefined, undefined, {}] }, script: (url) => (url.startsWith(CUSTOM_PROVIDER.url) ? { body: { results: [] } } : undefined) },
  {
    // Google Books volume shapes: largest image link, http to https, ISBN_13 over ISBN_10, no subtitle/authors/categories.
    file: 'google/scripted.json',
    call: { provider: 'GoogleBooks', method: 'search', args: ['Pride & Prejudice', 'Jane Austen'] },
    script: (url) =>
      new URL(url).host === 'www.googleapis.com'
        ? {
            body: {
              items: [
                googleBook('Pride and Prejudice', ['Jane Austen']),
                {
                  id: 'v2',
                  volumeInfo: {
                    title: 'Pride and Prejudice',
                    subtitle: 'Annotated',
                    authors: ['Jane Austen', 'Editor Name'],
                    publisherDate: '1813',
                    industryIdentifiers: [
                      { type: 'OTHER', identifier: 'x' },
                      { type: 'ISBN_10', identifier: '1' },
                      { type: 'ISBN_13', identifier: '13' }
                    ],
                    categories: 'not-an-array',
                    imageLinks: { thumbnail: 'https://books.example/t2.jpg' }
                  }
                },
                { id: 'v3', volumeInfo: { title: 'No extras', imageLinks: {} } },
                { id: 'v4' }
              ]
            }
          }
        : undefined
  },
  {
    // MusicBrainz answers legacy's requests with 403 (no User-Agent of its own reaches it), so its parsing is scripted.
    file: 'musicbrainz/scripted.json',
    call: { provider: 'MusicBrainz', method: 'searchTrack', args: [{ artist: 'Ludwig van Beethoven', isrc: 'X1', title: 'Für Elise', album: 'Bagatelles: 1', limit: 'x' }] },
    script: (url) => (new URL(url).host === 'musicbrainz.org' ? { body: { recordings: [{ id: 'r1', title: 'Für Elise' }] } } : undefined)
  },
  // AudiobookCovers' `res?.data || []`: an empty list, and a body that is null.
  { file: 'audiobookcovers/empty-list.json', call: { provider: 'AudiobookCovers', method: 'search', args: ['Nothing'] }, script: (url) => (new URL(url).host === 'api.audiobookcovers.com' ? { body: [] } : undefined) },
  { file: 'audiobookcovers/null-body.json', call: { provider: 'AudiobookCovers', method: 'search', args: ['Nothing'] }, script: (url) => (new URL(url).host === 'api.audiobookcovers.com' ? { body: null } : undefined) },
  { file: 'custom/unknown-provider.json', call: { provider: 'BookFinder', method: 'search', args: [null, 'custom-nope', 'Elantris', '', undefined, undefined, {}] }, script: () => undefined }
]

function write(file: string, recording: Recording): void {
  const path = join(FIXTURES, file)
  mkdirSync(join(path, '..'), { recursive: true })
  writeFileSync(path, JSON.stringify(recording, null, 2) + '\n')
}

export const readRecording = (file: string): Recording => JSON.parse(readFileSync(join(FIXTURES, file), 'utf8'))
/** The recording as the new modules replay it: their Open Library searches ask for 10 results, legacy's for all (`porting/metadata.md`). */
export function readRecordingForPort(file: string): Recording {
  const recording = readRecording(file)
  for (const request of recording.requests) if (request.url.startsWith('https://openlibrary.org//search.json?')) request.url += '&limit=10'
  return recording
}
export const recordingFiles = (dir: string): string[] =>
  existsSync(join(FIXTURES, dir))
    ? readdirSync(join(FIXTURES, dir))
        .filter((f) => f.endsWith('.json'))
        .map((f) => `${dir}/${f}`)
    : []

async function main(): Promise<void> {
  const record = process.argv.includes('--record')
  const only = process.argv.includes('--only') ? process.argv[process.argv.indexOf('--only') + 1]! : ''
  for (const c of CASES.filter((x) => x.file.includes(only))) {
    const existing = !record && existsSync(join(FIXTURES, c.file)) ? readRecording(c.file) : null
    if (!record && !existing) throw new Error(`${c.file}: not recorded yet, run with --record`)
    const { output, requests } = await runLegacy(c.call, existing ? replayTransport(existing.requests) : networkTransport)
    write(c.file, { call: c.call, requests, legacyOutput: output })
    console.log(`${c.file}: ${requests.length} requests`)
  }
  for (const s of SCENARIOS.filter((x) => x.file.includes(only))) {
    const { output, requests } = await runLegacy(s.call, scripted(s.script))
    write(s.file, { call: s.call, requests, legacyOutput: output })
    console.log(`${s.file}: ${requests.length} requests`)
  }
}

if (import.meta.main) await main()
