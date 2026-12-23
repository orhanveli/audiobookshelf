import { describe, expect, spyOn, test } from 'bun:test'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { EventEmitter } from 'node:events'
import type http from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { CacheManager } from '../../src/services/cache-manager'
import { AuthorService } from '../../src/services/items/authors'
import { CoverService } from '../../src/services/items/covers'
import { BASE, useTempDir } from '../auth/helpers'
import { signedInApp } from './helpers'

useTempDir()

const ID = '11111111-1111-4111-8111-111111111111'
const OTHER = '22222222-2222-4222-8222-222222222222'
const JPG = join(import.meta.dir, '../../../contract/fixtures/media/books/Author Two/Book Solo/cover.jpg')

async function setup() {
  const metadataPath = mkdtempSync(join(tmpdir(), 'abs-covers-'))
  const source = join(metadataPath, 'source.jpg')
  writeFileSync(source, 'img')
  const calls: Array<[string, string, number, number | null | undefined]> = []
  const cache = new CacheManager({
    metadataPath,
    media: {} as never,
    getCoverPath: async (id) => (id === ID ? source : null),
    getAuthorImagePath: async () => null,
    resize: async (input, output, width, height) => {
      calls.push([input, output, width, height])
      writeFileSync(output, 'resized')
      return true
    }
  })
  await cache.ensureCachePaths()
  return { cache, calls, source }
}

describe('CacheManager covers', () => {
  test('cache file is <id>_<w>[x<h>].<format> in <METADATA>/cache/covers, webp at 400 by default', async () => {
    const { cache } = await setup()
    expect(await cache.handleCoverCache(ID, {})).toEqual({ path: join(cache.coverCachePath, `${ID}_400.webp`), contentType: 'image/webp' })
    expect(await cache.handleCoverCache(ID, { format: 'jpeg', width: 100, height: 50 })).toEqual({ path: join(cache.coverCachePath, `${ID}_100x50.jpeg`), contentType: 'image/jpeg' })
  })

  test('two identical requests resize once', async () => {
    const { cache, calls, source } = await setup()
    await cache.handleCoverCache(ID, { format: 'png', width: 120 })
    await cache.handleCoverCache(ID, { format: 'png', width: 120 })
    expect(calls).toEqual([[source, join(cache.coverCachePath, `${ID}_120.png`), 120, null]])
  })

  test('400 for a bad format, id or dimension; 404 without a cover', async () => {
    const { cache } = await setup()
    expect(await cache.handleCoverCache(ID, { format: 'gif' })).toEqual({ status: 400 })
    expect(await cache.handleCoverCache('nope', {})).toEqual({ status: 400 })
    expect(await cache.handleCoverCache(ID, { width: 1.5 })).toEqual({ status: 400 })
    expect(await cache.handleCoverCache(OTHER, {})).toEqual({ status: 404 })
  })

  test('purgeCoverCache removes only the files starting with the id', async () => {
    const { cache } = await setup()
    for (const name of [`${ID}_400.webp`, `${ID}_100x50.jpeg`, `${OTHER}_400.webp`]) writeFileSync(join(cache.coverCachePath, name), 'x')
    await cache.purgeCoverCache(ID)
    expect(readdirSync(cache.coverCachePath)).toEqual([`${OTHER}_400.webp`])
  })

  test('purgeAll empties the cache and recreates its folders', async () => {
    const { cache } = await setup()
    writeFileSync(join(cache.coverCachePath, `${ID}_400.webp`), 'x')
    await cache.purgeAll()
    expect(readdirSync(cache.coverCachePath)).toEqual([])
    expect(existsSync(cache.itemCachePath)).toBe(true)
  })
})

describe('CoverService.uploadCoverFromUrl', () => {

  function coverService(storeCoverWithItem: boolean) {
    const root = mkdtempSync(join(tmpdir(), 'abs-cover-url-'))
    const metadataPath = join(root, 'metadata')
    const itemPath = join(root, 'item')
    mkdirSync(itemPath)
    const purged: string[] = []
    const covers = new CoverService({
      db: {} as never,
      config: { metadataPath, ssrf: {} as never },
      settings: { serverSettings: { storeCoverWithItem } as never },
      cache: { purgeCoverCache: async (id: string) => void purged.push(id) },
      ports: {} as never
    })
    // The download itself is `downloadImageFile`'s (SSRF-guarded); here it writes a real jpg
    spyOn(covers, 'downloadImageFile').mockImplementation(async (_url, path) => void copyFileSync(JPG, path))
    return { covers, metadataPath, itemPath, purged }
  }

  test('without force the cover goes to <METADATA>/items/<id> when storeCoverWithItem is off', async () => {
    const { covers, metadataPath, itemPath } = coverService(false)
    const result = await covers.uploadCoverFromUrl({ id: ID, path: itemPath, isFile: false }, 'http://x/c.jpg')
    expect(result).toEqual({ cover: join(metadataPath, 'items', ID, 'cover.jpg') })
    expect(readdirSync(itemPath)).toEqual([])
  })

  test('forceLibraryItemFolder puts the cover in the item folder although storeCoverWithItem is off (legacy create)', async () => {
    const { covers, itemPath, purged } = coverService(false)
    const result = await covers.uploadCoverFromUrl({ id: ID, path: itemPath, isFile: false }, 'http://x/c.jpg', true)
    expect(result).toEqual({ cover: join(itemPath, 'cover.jpg') })
    expect(existsSync(join(itemPath, 'cover.jpg'))).toBe(true)
    expect(purged).toEqual([ID])
  })

  test('without force a single-file item never uses its path, even with storeCoverWithItem on', async () => {
    const { covers, metadataPath, itemPath } = coverService(true)
    const result = await covers.uploadCoverFromUrl({ id: ID, path: itemPath, isFile: true }, 'http://x/c.jpg')
    expect(result).toEqual({ cover: join(metadataPath, 'items', ID, 'cover.jpg') })
  })
})

describe('CacheManager author images', () => {
  test('a cache hit answers before the author lookup (legacy handleAuthorCache order)', async () => {
    const metadataPath = mkdtempSync(join(tmpdir(), 'abs-images-'))
    const lookups: string[] = []
    const cache = new CacheManager({ metadataPath, media: {} as never, getCoverPath: async () => null, getAuthorImagePath: async (id) => (lookups.push(id), null), resize: async () => true })
    await cache.ensureCachePaths()
    writeFileSync(join(cache.imageCachePath, `${ID}_400.webp`), 'cached')
    expect(await cache.handleAuthorCache(ID, {})).toEqual({ path: join(cache.imageCachePath, `${ID}_400.webp`), contentType: 'image/webp' })
    expect(lookups).toEqual([])
    // A miss looks the author up (no image: 404)
    expect(await cache.handleAuthorCache(OTHER, {})).toEqual({ status: 404 })
    expect(lookups).toEqual([OTHER])
  })
})

describe('cover writes through the app', () => {

  async function app() {
    const signed = await signedInApp()
    const purged = spyOn(signed.deps.areas.items.cache, 'purgeCoverCache')
    return { ...signed, purged }
  }

  test('every cover write purges the item cover cache: upload, set (copy), url download, remove', async () => {
    const { deps, ids, purged } = await app()
    const covers = deps.areas.items.covers
    const book1 = (await deps.libraryItems.getExpandedById(ids.book1))!
    const file = { name: 'up.jpg', size: 1, mimetype: 'image/jpeg', tempFilePath: '', mv: async (dest: string) => copyFileSync(JPG, dest) }
    expect(await covers.uploadCover(book1, file)).toEqual({ cover: join(deps.config.metadataPath, 'items', ids.book1, 'cover.jpg') })
    expect(purged.mock.calls).toEqual([[ids.book1]])

    // An image library file that is not the current cover is copied into <METADATA>/items/<id> (the fixture's media
    // folder is not on this machine, so the item gets a library file in a temp folder)
    const solo = (await deps.libraryItems.getExpandedById(ids.solo))!
    const libraryCover = join(mkdtempSync(join(tmpdir(), 'abs-solo-')), 'folder.jpg')
    copyFileSync(JPG, libraryCover)
    solo.libraryFiles = [...(solo.libraryFiles ?? []), { ...solo.libraryFiles![0]!, metadata: { ...solo.libraryFiles![0]!.metadata, path: libraryCover } }]
    expect(await covers.validateCoverPath(libraryCover, solo)).toEqual({ cover: join(deps.config.metadataPath, 'items', ids.solo, 'cover.jpg'), updated: true })
    expect(purged.mock.calls.at(-1)).toEqual([ids.solo])

    spyOn(covers, 'downloadImageFile').mockImplementation(async (_url, path) => void copyFileSync(JPG, path))
    await covers.downloadCoverFromUrlNew('http://x/c.jpg', ids.book1, null)
    expect(purged.mock.calls.at(-1)).toEqual([ids.book1])

    purged.mockClear()
    const fresh = (await deps.libraryItems.getExpandedById(ids.solo))!
    expect(await covers.removeCover(fresh)).toEqual({ kind: 'status', status: 200 })
    expect(purged.mock.calls).toEqual([[ids.solo]])
  })

  test('PATCH /cover with a number, true, array or object answers the 500 page and writes nothing (legacy: the process exits)', async () => {
    const { request, deps, ids, purged } = await app()
    const before = (await deps.libraryItems.getExpandedById(ids.solo))!.media
    for (const cover of [5, true, ['x'], { a: 1 }]) {
      const res = await request('admin', `/items/${ids.solo}/cover`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ cover }) })
      expect(res.status).toBe(500)
      expect(await res.text()).toContain('<pre>Internal Server Error</pre>')
    }
    expect((await deps.libraryItems.getExpandedById(ids.solo))!.media).toEqual(before)
    expect(purged).not.toHaveBeenCalled()
  })

  test('POST /cover with a url and two cover parts takes the url branch, as legacy does', async () => {
    const { request, ids } = await app()
    const form = new FormData()
    form.append('url', 'http://127.0.0.1:1/x.jpg')
    form.append('cover', new Blob(['a']), 'a.jpg')
    form.append('cover', new Blob(['b']), 'b.jpg')
    // express-fileupload only parses a body with a length: send the encoded bytes with Content-Length (Bun does not expose
    // the encoded form's Content-Type, so it is rebuilt from the boundary line)
    const bytes = await new Response(form).arrayBuffer()
    const boundary = new TextDecoder().decode(bytes).split('\r\n')[0]!.slice(2)
    const headers = { 'content-type': `multipart/form-data; boundary=${boundary}`, 'content-length': String(bytes.byteLength) }
    const res = await request('admin', `/items/${ids.book1}/cover`, { method: 'POST', headers, body: bytes })
    // The SSRF guard refuses the loopback url: the url branch's 400, not the two-parts 500
    expect([res.status, await res.text()]).toEqual([400, 'Failed to download image from url'])
  })

  test('the public cover and image GETs answer 400 for a non-UUID id (past the auth guard)', async () => {
    const { app: honoApp } = await signedInApp()
    for (const path of ['/api/items/abc/cover', '/api/authors/abc/image']) expect((await honoApp.request(`${BASE}${path}`)).status).toBe(400)
  })
})

describe('P2-R40: a guarded cover or author image download fails on a redirect to the other protocol, as legacy', () => {
  /** A stand-in for http.request answering canned responses in order (as in test/lib/safe-fetch.test.ts). */
  function fakeHttp(responses: Array<{ status: number; headers?: Record<string, string> }>, seen: string[]): typeof http.request {
    let i = 0
    return ((url: URL, _options: http.RequestOptions, callback: (res: http.IncomingMessage) => void) => {
      const req = new EventEmitter() as EventEmitter & { end(body?: unknown): void }
      req.end = () => {
        seen.push(String(url))
        const canned = responses[Math.min(i++, responses.length - 1)]!
        const res = Object.assign(new PassThrough(), { statusCode: canned.status, statusMessage: '', headers: canned.headers ?? {} })
        callback(res as never)
        res.end('')
      }
      return req
    }) as never
  }
  const lookup = async () => [{ address: '8.8.8.8', family: 4 }]

  function services(location: string, seen: string[]) {
    const metadataPath = mkdtempSync(join(tmpdir(), 'abs-r40-'))
    const covers = new CoverService({
      db: {} as never,
      config: { metadataPath, ssrf: { disabled: false, whitelist: [], expProxySupport: false } },
      settings: { serverSettings: { storeCoverWithItem: false } as never },
      cache: { purgeCoverCache: async () => {} },
      ports: {} as never,
      fetchHooks: { lookup, request: fakeHttp([{ status: 302, headers: { location } }, { status: 404 }], seen) }
    })
    const authors = new AuthorService({ db: {} as never, config: { metadataPath }, libraryItems: {} as never, filterData: {} as never, cache: {} as never, covers, ports: {} as never })
    return { covers, authors, metadataPath }
  }

  // Legacy probe (axios 0.27.2, follow-redirects 1.15.5, one agent for both protocols): `Redirected request failed: Protocol "https:" not supported. Expected "http:"`
  for (const [from, to, protocol, expected] of [
    ['http://pub.test/a.jpg', 'https://pub.test/b.jpg', 'https:', 'http:'],
    ['https://pub.test/a.jpg', 'http://pub.test/b.jpg', 'http:', 'https:']
  ] as const) {
    test(`${from.split(':')[0]} to ${protocol.slice(0, -1)}: the author image answers legacy's text, the cover legacy's fixed text; no second hop, no file`, async () => {
      const seen: string[] = []
      const { covers, authors, metadataPath } = services(to, seen)
      expect(await authors.saveAuthorImage({ id: ID }, from)).toEqual({ error: `Redirected request failed: Protocol "${protocol}" not supported. Expected "${expected}"` })
      expect(seen).toEqual([from])
      expect(await covers.downloadCoverFromUrlNew(from, ID, null)).toEqual({ error: 'Failed to download image from url' })
      expect(seen).toEqual([from, from])
      expect(existsSync(join(metadataPath, 'authors', `${ID}.jpg`))).toBe(false)
    })
  }
})

describe('upstream #4805: an image sent without a content type is judged by its bytes', () => {
  const SVG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>')

  function services(headers: Record<string, string>, body: Buffer) {
    const metadataPath = mkdtempSync(join(tmpdir(), 'abs-4805-'))
    const request = ((_url: URL, _options: http.RequestOptions, callback: (res: http.IncomingMessage) => void) => {
      const res = Object.assign(new PassThrough(), { statusCode: 200, statusMessage: '', headers })
      return Object.assign(new EventEmitter(), { end: () => (callback(res as never), res.end(body)) })
    }) as never
    const covers = new CoverService({
      db: {} as never,
      config: { metadataPath, ssrf: { disabled: false, whitelist: [], expProxySupport: false } },
      settings: { serverSettings: { storeCoverWithItem: false } as never },
      cache: { purgeCoverCache: async () => {} },
      ports: {} as never,
      fetchHooks: { lookup: async () => [{ address: '8.8.8.8', family: 4 }], request }
    })
    const authors = new AuthorService({ db: {} as never, config: { metadataPath }, libraryItems: {} as never, filterData: {} as never, cache: {} as never, covers, ports: {} as never })
    return { covers, authors, itemDir: join(metadataPath, 'items', ID), authorDir: join(metadataPath, 'authors') }
  }
  const url = 'http://pub.test/a.jpg'

  test('an image is accepted, as a cover and as an author image', async () => {
    const jpg = readFileSync(JPG)
    const { covers, authors, itemDir, authorDir } = services({}, jpg)
    expect(await covers.downloadCoverFromUrlNew(url, ID, null)).toEqual({ cover: join(itemDir, 'cover.jpg') })
    expect(await authors.saveAuthorImage({ id: ID }, url)).toEqual({ path: join(authorDir, `${ID}.jpg`) })
    expect([readFileSync(join(itemDir, 'cover.jpg')).equals(jpg), readFileSync(join(authorDir, `${ID}.jpg`)).equals(jpg)]).toEqual([true, true])
    expect([readdirSync(itemDir), readdirSync(authorDir)]).toEqual([['cover.jpg'], [`${ID}.jpg`]])
  })

  test('anything else is refused, and the author image already there stays', async () => {
    for (const body of [SVG, Buffer.from('<html></html>'), Buffer.alloc(0)]) {
      const { covers, authors, itemDir, authorDir } = services({}, body)
      mkdirSync(authorDir, { recursive: true })
      writeFileSync(join(authorDir, `${ID}.jpg`), 'the old image')
      expect(await covers.downloadCoverFromUrlNew(url, ID, null)).toEqual({ error: 'Failed to download image from url' })
      expect(await authors.saveAuthorImage({ id: ID }, url)).toEqual({ error: 'Invalid content type ""' })
      expect([readdirSync(itemDir), readdirSync(authorDir)]).toEqual([[], [`${ID}.jpg`]])
      expect(readFileSync(join(authorDir, `${ID}.jpg`), 'utf8')).toBe('the old image')
    }
  })

  test('a wrong content type is still refused, whatever the bytes are', async () => {
    for (const type of ['text/html', 'application/octet-stream', 'image/svg+xml']) {
      const { covers, authors, itemDir, authorDir } = services({ 'content-type': type }, readFileSync(JPG))
      expect(await covers.downloadCoverFromUrlNew(url, ID, null)).toEqual({ error: 'Failed to download image from url' })
      expect(await authors.saveAuthorImage({ id: ID }, url)).toEqual({ error: `Invalid content type "${type}"` })
      expect([readdirSync(itemDir), readdirSync(authorDir)]).toEqual([[], []])
    }
  })
})
