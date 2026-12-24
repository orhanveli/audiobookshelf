import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import { HttpError, httpGet, withAxiosParams, type Fetch } from '../../src/services/metadata/http'
import { Audible } from '../../src/services/metadata/providers/audible'
import { AudiobookCovers } from '../../src/services/metadata/providers/audiobook-covers'
import { Audnexus } from '../../src/services/metadata/providers/audnexus'
import { DR } from '../../src/services/metadata/providers/dr'
import { FantLab } from '../../src/services/metadata/providers/fantlab'
import { GoogleBooks } from '../../src/services/metadata/providers/google-books'
import { ITunes } from '../../src/services/metadata/providers/itunes'
import { Kitapyurdu } from '../../src/services/metadata/providers/kitapyurdu'
import { MusicBrainz } from '../../src/services/metadata/providers/music-brainz'
import { OpenLibrary } from '../../src/services/metadata/providers/open-library'
import { Storytel } from '../../src/services/metadata/providers/storytel'
import { normalizeUrl, readRecordingForPort, recordingFiles, replay } from './record'

const PROVIDERS: Record<string, (fetch: Fetch) => object> = {
  GoogleBooks: (f) => new GoogleBooks(f),
  Audible: (f) => new Audible(f),
  Audnexus: (f) => new Audnexus(f),
  AudiobookCovers: (f) => new AudiobookCovers(f),
  FantLab: (f) => new FantLab(f),
  iTunes: (f) => new ITunes(f),
  OpenLibrary: (f) => new OpenLibrary(f),
  Storytel: (f) => new Storytel(f),
  DR: (f) => new DR(f),
  Kitapyurdu: (f) => new Kitapyurdu(f),
  MusicBrainz: (f) => new MusicBrainz(f)
}

const json = (value: unknown) => JSON.stringify(value === undefined ? null : value)
const sorted = (urls: string[]) => urls.map(normalizeUrl).sort()

beforeEach(() => {
  for (const level of ['debug', 'info', 'warn', 'error'] as const) spyOn(console, level).mockImplementation(() => {})
})
afterEach(() => {
  for (const level of ['debug', 'info', 'warn', 'error'] as const) (console[level] as unknown as { mockRestore(): void }).mockRestore()
})

describe('providers on recorded responses equal legacy (key order included) and send the same requests', () => {
  const files = ['google', 'audible', 'audnexus', 'audiobookcovers', 'fantlab', 'itunes', 'openlibrary', 'storytel', 'dr', 'kitapyurdu', 'musicbrainz'].flatMap(recordingFiles)
  test('every provider has recordings', () => {
    expect(new Set(files.map((f) => f.split('/')[0])).size).toBe(11)
  })
  for (const file of files) {
    test(file, async () => {
      const { call, requests, legacyOutput } = readRecordingForPort(file)
      const { fetch, urls } = replay(requests)
      const provider = PROVIDERS[call.provider]!(fetch) as Record<string, (...args: unknown[]) => Promise<unknown>>
      const output = await provider[call.method]!(...call.args)
      expect(json(output)).toBe(json(legacyOutput))
      expect(sorted(urls)).toEqual(sorted(requests.map((r) => r.url)))
    })
  }
})

// Upstream #5048: legacy asks for every result (100) and then sends one more request for each, at once.
test('Open Library searches ask for at most 10 results', async () => {
  const urls: string[] = []
  const openLibrary = new OpenLibrary((async (url: string) => (urls.push(url), Response.json({ docs: [] }))) as unknown as Fetch)
  await openLibrary.searchTitle('Focus')
  await openLibrary.search({ title: 'Focus' })
  expect(urls.map((url) => new URL(url).search)).toEqual(['?title=Focus&limit=10', '?title=Focus&limit=10'])
})

describe('httpGet (legacy axios 0.27 get)', () => {
  const answer = (body: string, init: ResponseInit = {}): Fetch => (async () => new Response(body, init)) as unknown as Fetch

  test('parses a JSON body (even where legacy asked for responseType text: axios 0.27 forcedJSONParsing) and keeps other text', async () => {
    expect(await httpGet(answer('{"a":1}'), 'https://x.test')).toEqual({ a: 1 })
    expect(await httpGet(answer('<html>'), 'https://x.test')).toBe('<html>')
    expect(await httpGet(answer(''), 'https://x.test')).toBe('')
  })

  test('rejects a non-2xx status with axios message and the response', async () => {
    const error = await httpGet(answer('no', { status: 429, headers: { 'retry-after': '1' } }), 'https://x.test').catch((e) => e)
    expect(error).toBeInstanceOf(HttpError)
    expect(error.message).toBe('Request failed with status code 429')
    expect(error.response.status).toBe(429)
    expect(error.response.headers.get('retry-after')).toBe('1')
  })

  test('times out with axios message', async () => {
    const hang = ((_: unknown, init: RequestInit) => new Promise((_resolve, reject) => init.signal!.addEventListener('abort', () => reject(init.signal!.reason)))) as unknown as Fetch
    const error = await httpGet(hang, 'https://x.test', { timeout: 20 }).catch((e) => e)
    expect(error.message).toBe('timeout of 20ms exceeded')
  })

  test('withAxiosParams encodes like axios buildURL and skips null/undefined', () => {
    expect(withAxiosParams('https://itunes.apple.com/search', { term: 'a b:c,d$[e]&f/é', media: 'podcast', lang: undefined, limit: null, country: 'us' })).toBe('https://itunes.apple.com/search?term=a+b:c,d$[e]%26f%2F%C3%A9&media=podcast&country=us')
    expect(withAxiosParams('https://x.test/?a=1', { b: 2 })).toBe('https://x.test/?a=1&b=2')
    expect(withAxiosParams('https://x.test/', {})).toBe('https://x.test/')
  })
})

describe('D&R and Kitapyurdu on a JSON answer', () => {
  // Legacy asks axios for responseType text, but axios 0.27 parses a JSON body anyway, so the scraper's html.matchAll throws
  // and the search route answers 500 (probed on legacy through record.ts's axios adapter).
  const json = (async () => Response.json({ captcha: true })) as unknown as Fetch
  test.each([
    ['DR', () => new DR(json).search('Kitap', 'Yazar')],
    ['Kitapyurdu', () => new Kitapyurdu(json).search('Kitap', 'Yazar')]
  ])('%s rejects with html.matchAll is not a function, like legacy', async (_name, search) => {
    await expect(search()).rejects.toThrow('html.matchAll is not a function')
  })
})

describe('Audnexus', () => {
  test('a 429 waits retry-after seconds (5 when missing) and sends the request again, through the throttle', async () => {
    const answers = [new Response('', { status: 429, headers: { 'retry-after': '2' } }), new Response('', { status: 429 }), Response.json({ chapters: [] })]
    const urls: string[] = []
    const fetch = (async (url: string) => {
      urls.push(url)
      return answers.shift()!
    }) as unknown as Fetch
    const waits: number[] = []
    const audnexus = new Audnexus(fetch, async (ms) => void waits.push(ms))
    expect(await audnexus.getChaptersByASIN('b016ln23cc', 'uk')).toEqual({ chapters: [] })
    expect(waits).toEqual([2000, 5000])
    expect(urls).toEqual(Array(3).fill('https://api.audnex.us/books/B016LN23CC/chapters?region=uk'))
  })

  test('requests are spaced by the throttle (limit 1 per 150 ms)', async () => {
    const times: number[] = []
    const audnexus = new Audnexus((async () => {
      times.push(performance.now())
      return Response.json([])
    }) as unknown as Fetch)
    await Promise.all([audnexus.authorASINsRequest('a'), audnexus.authorASINsRequest('b'), audnexus.authorASINsRequest('c')])
    expect(times[2]! - times[0]!).toBeGreaterThanOrEqual(290)
  })

  test('authorRequest with an invalid ASIN answers null without a request', () => {
    const audnexus = new Audnexus((async () => {
      throw new Error('no request expected')
    }) as unknown as Fetch)
    expect(audnexus.authorRequest('bad')).toBeNull()
  })
})
