import { afterAll, beforeAll, describe, expect, spyOn, test } from 'bun:test'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { EventEmitter } from 'node:events'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { CacheManager } from '../../src/services/cache-manager'
import { AuthorService } from '../../src/services/items/authors'
import { shouldIgnoreFile } from '../../src/lib/file-ignore'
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

  test('purgeImages empties the cover and author image cache and leaves the item cache', async () => {
    const { cache } = await setup()
    await cache.ensureCachePaths()
    for (const dir of [cache.coverCachePath, cache.imageCachePath, cache.itemCachePath]) writeFileSync(join(dir, 'x'), '')
    await cache.purgeImages()
    expect([cache.coverCachePath, cache.imageCachePath, cache.itemCachePath].map((dir) => readdirSync(dir))).toEqual([[], [], ['x']])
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

describe('an aborted cover download', () => {
  // `/stalled` sends headers and a part of the body, `/untyped` the same without a content type, `/silent` nothing
  const over = Promise.withResolvers<void>()
  let stub: ReturnType<typeof Bun.serve>
  beforeAll(() => {
    stub = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch(req) {
        const { pathname } = new URL(req.url)
        if (pathname === '/silent') return over.promise.then(() => new Response('late'))
        const part = new ReadableStream({
          async start(out) {
            if (pathname === '/whole') return out.enqueue(readFileSync(JPG)), out.close()
            out.enqueue(new Uint8Array(200_000).fill(1))
            await over.promise
            out.close()
          }
        })
        return new Response(part, { headers: pathname === '/untyped' ? {} : { 'content-type': 'image/jpeg' } })
      }
    })
  })
  afterAll(() => {
    over.resolve()
    return stub.stop(true)
  })

  function setup(disabled: boolean) {
    const dir = mkdtempSync(join(tmpdir(), 'abs-cover-abort-'))
    const covers = new CoverService({
      db: {} as never,
      config: { metadataPath: dir, ssrf: { disabled, whitelist: [], expProxySupport: false } },
      settings: { serverSettings: {} as never },
      cache: { purgeCoverCache: async () => {} },
      ports: {} as never,
      fetchHooks: { isBlocked: () => false }
    })
    const abort = new AbortController()
    const download = (path: string) => covers.uploadCoverFromUrl({ id: ID, path: dir, isFile: false }, new URL(path, stub.url).href, true, abort.signal)
    return { dir, abort, download, covers }
  }

  for (const disabled of [false, true]) {
    const mode = `request filter ${disabled ? 'off' : 'on'}`
    for (const [path, file] of [['/stalled', '.cover.download'], ['/untyped', '.cover.download']] as const) {
      test(`in the middle of the body: ends at once and leaves no file, also later (${path}, ${mode})`, async () => {
        const { dir, abort, download } = setup(disabled)
        const result = download(path)
        while (!existsSync(join(dir, file))) await Bun.sleep(5)
        await Bun.sleep(50) // the part is on its way to the disk
        const start = Date.now()
        abort.abort()
        expect(await result).toEqual({ error: 'Failed to download image from url' })
        expect(Date.now() - start).toBeLessThan(1000)
        expect(readdirSync(dir)).toEqual([])
        await Bun.sleep(100)
        expect(readdirSync(dir)).toEqual([])
      })
    }

    test(`a connection that breaks off leaves the image that was there, and nothing else (${mode})`, async () => {
      const { dir, covers } = setup(disabled)
      const image = join(dir, 'author.jpg')
      writeFileSync(image, 'the old image')
      const broken = http.createServer((_req, res) => {
        res.writeHead(200, { 'content-type': 'image/jpeg' }).write(Buffer.alloc(200_000, 1))
        setTimeout(() => res.destroy(), 50)
      })
      await new Promise<void>((resolve) => broken.listen(0, '127.0.0.1', resolve))
      try {
        await expect(covers.downloadImageFile(`http://127.0.0.1:${(broken.address() as AddressInfo).port}/`, image)).rejects.toThrow()
      } finally {
        broken.close()
      }
      expect(readdirSync(dir)).toEqual(['author.jpg'])
      expect(readFileSync(image, 'utf8')).toBe('the old image')
    })

    test(`what a crash left of a longer download is ignored by scans and replaced by the next one (${mode})`, async () => {
      const { dir, covers } = setup(disabled)
      for (const name of ['.cover.download', 'author.jpg.download']) expect(shouldIgnoreFile(`Author/Book/${name}`)).toBeTruthy()
      writeFileSync(join(dir, 'author.jpg.download'), Buffer.alloc(500_000))
      await covers.downloadImageFile(new URL('/whole', stub.url).href, join(dir, 'author.jpg'))
      expect(readdirSync(dir)).toEqual(['author.jpg'])
      expect(readFileSync(join(dir, 'author.jpg')).equals(readFileSync(JPG))).toBe(true)
    })

    test(`before the answer: ends at once and keeps a file named cover that was there (${mode})`, async () => {
      const { dir, abort, download } = setup(disabled)
      writeFileSync(join(dir, 'cover'), 'mine')
      const result = download('/silent')
      await Bun.sleep(30)
      abort.abort()
      expect(await result).toEqual({ error: 'Failed to download image from url' })
      expect(readdirSync(dir)).toEqual(['cover'])
    })
  }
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
    const coverFolder = join(deps.config.metadataPath, 'items', ids.book1)
    mkdirSync(coverFolder, { recursive: true })
    writeFileSync(join(coverFolder, `.${crypto.randomUUID()}.partial`), 'left by a crash')
    expect(await covers.uploadCover(book1, file)).toEqual({ cover: join(deps.config.metadataPath, 'items', ids.book1, 'cover.jpg') })
    expect(purged.mock.calls).toEqual([[ids.book1]])
    expect(readdirSync(coverFolder).filter((name) => name.endsWith('.partial'))).toEqual([])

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

describe('a guarded cover or author image download follows a redirect to the other protocol (upstream #5230)', () => {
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

  function services(location: string, seen: string[], address = '8.8.8.8') {
    const metadataPath = mkdtempSync(join(tmpdir(), 'abs-r40-'))
    const covers = new CoverService({
      db: {} as never,
      config: { metadataPath, ssrf: { disabled: false, whitelist: [], expProxySupport: false } },
      settings: { serverSettings: { storeCoverWithItem: false } as never },
      cache: { purgeCoverCache: async () => {} },
      ports: {} as never,
      fetchHooks: {
        lookup: async (host) => [{ address: host === 'pub.test' ? '8.8.8.8' : address, family: 4 }],
        request: fakeHttp([{ status: 302, headers: { location } }, { status: 200, headers: { 'content-type': 'image/jpeg' } }], seen)
      }
    })
    const authors = new AuthorService({ db: {} as never, config: { metadataPath }, libraryItems: {} as never, filterData: {} as never, cache: {} as never, covers, ports: {} as never })
    return { covers, authors, metadataPath }
  }

  for (const [from, to] of [
    ['http://pub.test/a.jpg', 'https://cdn.test/b.jpg'],
    ['https://pub.test/a.jpg', 'http://cdn.test/b.jpg']
  ] as const) {
    test(`${from} to ${to}`, async () => {
      const seen: string[] = []
      const { authors, metadataPath } = services(to, seen)
      const path = join(metadataPath, 'authors', `${ID}.jpg`)
      expect(await authors.saveAuthorImage({ id: ID }, from)).toEqual({ path })
      expect(seen).toEqual([from, to])
      expect(existsSync(path)).toBe(true)
    })

    test(`${from} to a private address behind ${to}: blocked on that hop, no file`, async () => {
      const seen: string[] = []
      const { authors, metadataPath } = services(to, seen, '10.0.0.1')
      expect(await authors.saveAuthorImage({ id: ID }, from)).toEqual({ error: 'Call to 10.0.0.1 is blocked.' })
      expect(await services(to, seen, '10.0.0.1').covers.downloadCoverFromUrlNew(from, ID, null)).toEqual({ error: 'Failed to download image from url' })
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
