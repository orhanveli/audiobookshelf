import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import * as fsPromises from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { extname, join } from 'node:path'
import type { Server } from 'node:http'
import { eq } from 'drizzle-orm'
import { libraries, libraryFolders, libraryItems, users } from '../../src/db/schema'
import { downloadAudioMimeType, isAppleMobileBrowser } from '../../src/services/items/files'
import { sanitizeFilename } from '../../src/lib/upload-path'
import { useTempDir } from '../auth/helpers'
import { signedInApp } from './helpers'

// Legacy's own modules are the oracles.
// @ts-expect-error legacy CommonJS, no types
const uaParser = (await import('../../../legacy/server/libs/uaParser/index.js')).default as (ua?: string) => { device: { vendor?: string; type?: string }; engine: { name?: string } }
// @ts-expect-error legacy CommonJS, no types
const express = (await import('../../../legacy/node_modules/express')).default as () => any

useTempDir()

let media: string
let m4b: string // 1000 bytes
beforeAll(() => {
  media = mkdtempSync(join(tmpdir(), 'abs-items-files-'))
  m4b = join(media, 'book.m4b')
  writeFileSync(m4b, Buffer.alloc(1000, 7))
  utimesSync(m4b, 1_700_000_000, 1_700_000_000)
})
afterAll(() => rmSync(media, { recursive: true, force: true }))

const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.1 Mobile/15E148 Safari/604.1'
const USER_AGENTS = [
  undefined,
  '',
  IPHONE,
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/120.0.6099.119 Mobile/15E148 Safari/604.1',
  'Mozilla/5.0 (iPod touch; CPU iPhone OS 12_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/12.1.2 Mobile/15E148 Safari/604.1',
  'Mozilla/5.0 (iPad; CPU OS 17_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.1 Mobile/15E148 Safari/604.1',
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.1 Safari/605.1.15',
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
  'Mozilla/5.0 (Linux; Android 14; SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36',
  // a Samsung token before the iPhone rule wins the device match
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_1 like Mac OS X; SM-G991B) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148',
  // iPhone with an engine other than WebKit
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_1 like Mac OS X) Gecko/20100101 rv:120.0 Firefox/120.0',
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_1 like Mac OS X) Presto/2.12 AppleWebKit/605.1.15',
  'Audiobookshelf/1.0 (iPhone; iOS 17) CFNetwork/1474 Darwin/23.0.0',
  // the iPhone token past ua-parser's 255-character cut
  `${'x'.repeat(260)} (iPhone; CPU iPhone OS 17_1 like Mac OS X) AppleWebKit/605.1.15`,
  `   ${'y'.repeat(250)} (iPhone; x) AppleWebKit/605.1.15`
]

describe('isAppleMobileBrowser (legacy ua-parser-js 0.7.31 verdict)', () => {
  test.each(USER_AGENTS.map((ua) => [ua?.slice(0, 60) ?? 'undefined', ua] as const))('%s', (_label, ua) => {
    const legacy = uaParser(ua)
    expect(isAppleMobileBrowser(ua)).toBe(legacy.device.vendor === 'Apple' && legacy.device.type === 'mobile' && legacy.engine.name === 'WebKit')
  })

  test('audio/mp4 (m4b, m4a, mp4) becomes audio/m4b on an Apple mobile browser; other types and browsers keep theirs', () => {
    expect(downloadAudioMimeType('audio/mp4', IPHONE)).toBe('audio/m4b')
    expect(downloadAudioMimeType('audio/mpeg', IPHONE)).toBe('audio/mpeg')
    expect(downloadAudioMimeType('audio/mp4', USER_AGENTS[7])).toBe('audio/mp4')
    expect(downloadAudioMimeType(null, IPHONE)).toBeNull()
  })
})

/** The fixture app with Book Solo's book.m4b library file (and, with `asFile`, the item itself) pointing at `path`. */
async function withSoloAt(path: string, asFile = false) {
  const app = await signedInApp()
  const solo = (await app.deps.db.select().from(libraryItems).where(eq(libraryItems.id, app.ids.solo)))[0]!
  const libraryFiles = solo.libraryFiles!.map((lf) => (lf.metadata.filename === 'book.m4b' ? { ...lf, metadata: { ...lf.metadata, path } } : lf))
  await app.deps.db
    .update(libraryItems)
    .set(asFile ? { libraryFiles, isFile: true, path, relPath: 'book.m4b' } : { libraryFiles })
    .where(eq(libraryItems.id, app.ids.solo))
  return { ...app, m4bIno: libraryFiles.find((lf) => lf.metadata.filename === 'book.m4b')!.ino }
}

describe('GET /items/:id/download of a single-file item (res.download)', () => {
  test('sends the file as an attachment named by relPath, with the audio type', async () => {
    const { get, ids } = await withSoloAt(m4b, true)
    const res = await get('root', `/items/${ids.solo}/download`)
    expect([res.status, res.headers.get('content-type'), res.headers.get('content-disposition'), res.headers.get('content-length')]).toEqual([200, 'audio/mp4', 'attachment; filename="book.m4b"', '1000'])
    expect((await res.arrayBuffer()).byteLength).toBe(1000)
  })
})

describe('download permission', () => {
  test('a user without `download`: 403 on /download and /file/:fileid/download, /file/:fileid still served', async () => {
    const { deps, get, ids, m4bIno } = await withSoloAt(m4b)
    const user = (await deps.db.select().from(users).where(eq(users.username, 'root')))[0]!
    await deps.db.update(users).set({ permissions: { ...user.permissions!, download: false } }).where(eq(users.id, user.id))
    expect((await get('root', `/items/${ids.solo}/download`)).status).toBe(403)
    expect((await get('root', `/items/${ids.solo}/file/${m4bIno}/download`)).status).toBe(403)
    expect((await get('root', `/items/${ids.solo}/file/${m4bIno}`)).status).toBe(200)
  })
})

describe('send errors in the callback form match legacy res.download + handleDownloadError', () => {
  let server: Server
  // Connection headers, the app's parity headers (legacy's own middleware, not in this bare Express), and content-length,
  // which `app.request` leaves to the socket layer (the contract cases compare it over a real socket).
  const IGNORED = new Set(['date', 'connection', 'keep-alive', 'x-powered-by', 'transfer-encoding', 'content-length', 'referrer-policy', 'content-security-policy'])
  const snapshot = async (res: Response) => ({ status: res.status, headers: [...res.headers].filter(([k]) => !IGNORED.has(k)).sort(([a], [b]) => (a < b ? -1 : 1)), body: await res.text() })
  beforeAll(async () => {
    // LibraryItemController.downloadLibraryFile / getEBookFile, reduced to the response calls.
    const handleDownloadError = (error: any, res: any) => {
      if (!res.headersSent) return error.code === 'ENOENT' ? res.status(404).send('File not found') : res.status(500).send('Download failed')
    }
    const legacy = express()
    legacy.set('env', 'production')
    legacy.get('/file-download', (req: any, res: any) => {
      res.setHeader('Content-Type', 'audio/mp4')
      res.download(req.query.path, 'book.m4b', (error: any) => error && handleDownloadError(error, res))
    })
    legacy.get('/ebook', (req: any, res: any) => res.sendFile(req.query.path, (error: any) => error && handleDownloadError(error, res)))
    server = legacy.listen(0)
    await new Promise((resolve) => server.once('listening', resolve))
  })
  afterAll(() => server.close())
  const theirs = (route: string, path: string, headers: Record<string, string> = {}) => fetch(`http://127.0.0.1:${(server.address() as { port: number }).port}/${route}?path=${encodeURIComponent(path)}`, { headers })

  test.each([
    ['a range past the end (416 inside send)', { range: 'bytes=5000-' }],
    ['If-Match mismatch (412 inside send)', { 'if-match': '"nope"' }]
  ])('file download, %s: 500 "Download failed" over the headers send had set', async (_name, headers) => {
    const { get, ids, m4bIno } = await withSoloAt(m4b)
    const mine = await snapshot(await get('root', `/items/${ids.solo}/file/${m4bIno}/download`, headers))
    expect(mine).toEqual(await snapshot(await theirs('file-download', m4b, headers)))
    expect(mine.status).toBe(500)
  })

  test('file download of a missing file: 404 "File not found" with the audio type and charset', async () => {
    const missing = join(media, 'gone.m4b')
    const { get, ids, m4bIno } = await withSoloAt(missing)
    const mine = await snapshot(await get('root', `/items/${ids.solo}/file/${m4bIno}/download`))
    expect(mine).toEqual(await snapshot(await theirs('file-download', missing)))
    expect([mine.status, mine.body]).toEqual([404, 'File not found'])
  })

  test('ebook by file id that is missing on disk: 404 "File not found" as text/html', async () => {
    const missing = join(media, 'gone.epub')
    const app = await signedInApp()
    const ebookItem = (await app.deps.db.select().from(libraryItems).where(eq(libraryItems.id, app.ids.ebook)))[0]!
    const epub = ebookItem.libraryFiles![0]!
    await app.deps.db.update(libraryItems).set({ libraryFiles: [{ ...epub, metadata: { ...epub.metadata, path: missing } }] }).where(eq(libraryItems.id, app.ids.ebook))
    const mine = await snapshot(await app.get('user', `/items/${app.ids.ebook}/ebook/${epub.ino}`))
    expect(mine).toEqual(await snapshot(await theirs('ebook', missing)))
    expect(mine.headers).toContainEqual(['content-type', 'text/html; charset=utf-8'])
  })
})

// @ts-expect-error legacy CommonJS, no types
const legacyFileUtils = (await import('../../../legacy/server/utils/fileUtils.js')).default as { sanitizeFilename: (name: unknown) => string | false }

describe('upload (legacy MiscController.handleUpload, uploadPath)', () => {
  // legacy's Logger writes its debug lines with console.debug
  let consoleDebug: ReturnType<typeof spyOn>
  beforeEach(() => void (consoleDebug = spyOn(console, 'debug').mockImplementation(() => {})))
  afterEach(() => consoleDebug.mockRestore())

  test.each(['a:b:c?.mp3', 'con.mp3', '...', 'tail. . ', 'tab\there  two', 'Ünïcödé.m4b', 'x'.repeat(300) + '.mp3', '😀'.repeat(140) + '.flac', 'line\nbreak', '../../evil.mp3', 'a/b.mp3', '..\\x', '/etc/passwd', '. .', `Vol. 1 ${'x'.repeat(90)}`, `Vol. 1 ${'x'.repeat(200)}`, `Vol. 1 ${'x'.repeat(251)}`, 5, null])('sanitizeFilename(%p) as legacy', (name) => {
    expect(sanitizeFilename(name)).toBe(legacyFileUtils.sanitizeFilename(name))
  })

  test.each(['長'.repeat(100) + '.mp3', `Ep 12 ${'한국어 '.repeat(40)}.m4a`, 'ü長😀'.repeat(60) + '.mp3', '長'.repeat(100)])('sanitizeFilename(%#) fits the 255 UTF-8 bytes Linux allows, whole characters only (upstream #4121)', (name) => {
    const sanitized = sanitizeFilename(name) as string
    const ext = extname(name)
    expect(sanitized).toEndWith(ext)
    expect(name).toStartWith(sanitized.slice(0, sanitized.length - ext.length))
    expect(Buffer.byteLength(sanitized)).toBeLessThanOrEqual(255)
    expect(Buffer.byteLength(sanitized)).toBeGreaterThan(245)
  })

  // 84 characters make a last part of exactly 255 bytes: it fits, but nothing before it does
  test.each([`Vol. 1 ${'長'.repeat(100)}`, `Vol. 1 ${'x'.repeat(300)}`, `Vol. 1 ${'長'.repeat(83)}ab`, ...[82, 83, 84, 85].map((n) => `Vol.1 ${'長'.repeat(n)}`)])('sanitizeFilename(%#) cuts the whole name when what follows its last dot leaves no room (upstream #4121)', (name) => {
    const sanitized = sanitizeFilename(name) as string
    expect(name).toStartWith(sanitized)
    expect(sanitized).toMatch(/^Vol\. ?1 長|^Vol\. 1 x/)
    expect(Buffer.byteLength(sanitized)).toBeLessThanOrEqual(255)
  })

  /** The upload service with the books library folder moved to a temp dir; `as` is a fixture user with permission overrides. */
  async function uploadSetup() {
    const { deps } = await signedInApp()
    const root = mkdtempSync(join(media, 'lib-'))
    const books = (await deps.db.select().from(libraries).where(eq(libraries.mediaType, 'book')))[0]!
    const folder = (await deps.db.select().from(libraryFolders).where(eq(libraryFolders.libraryId, books.id)))[0]!
    await deps.db.update(libraryFolders).set({ path: root }).where(eq(libraryFolders.id, folder.id))
    const as = async (username: string, permissions: Record<string, unknown> = {}) => {
      const user = (await deps.db.select().from(users).where(eq(users.username, username)))[0]!
      return { ...user, permissions: { ...user.permissions!, ...permissions } }
    }
    const fields = (extra: Record<string, string>) => ({ library: books.id, folder: folder.id, ...extra })
    const file = (name: string, content = name, fail = false) => ({ name, mv: async (dest: string) => (fail ? Promise.reject(Object.assign(new Error('disk full'), { code: 'ENOSPC' })) : writeFileSync(dest, content)) })
    return { upload: deps.areas.items.upload, root, as, fields, file }
  }

  test('a new folder: every file written, 200', async () => {
    const { upload, root, as, fields, file } = await uploadSetup()
    expect(await upload.handleUpload(await as('admin'), fields({ title: 'T', author: 'A' }), [file('a.mp3'), file('b.mp3')])).toEqual({ kind: 'status', status: 200 })
    expect(await Bun.file(join(root, 'A/T/b.mp3')).text()).toBe('b.mp3')
  })

  test('a failed move rolls back the folders this request created', async () => {
    const { upload, root, as, fields, file } = await uploadSetup()
    expect(await upload.handleUpload(await as('admin'), fields({ title: 'T', author: 'A' }), [file('a.mp3'), file('b.mp3', '', true)])).toEqual({ kind: 'status', status: 500 })
    expect(existsSync(join(root, 'A'))).toBe(false)
  })

  test('nothing of an upload is visible until every file has been copied; an overwritten file is whole all the time', async () => {
    const { upload, root, as, fields } = await uploadSetup()
    mkdirSync(join(root, 'A/T'), { recursive: true })
    writeFileSync(join(root, 'A/T/a.mp3'), 'old')
    writeFileSync(join(root, 'A/T', `.${crypto.randomUUID()}.partial`), 'left by a crash')
    const seen: string[][] = []
    const file = (name: string) => ({
      name,
      mv: async (dest: string) => {
        writeFileSync(dest, 'half')
        const visible = readdirSync(join(root, 'A/T')).filter((entry) => !entry.startsWith('.'))
        seen.push([...visible, readFileSync(join(root, 'A/T/a.mp3'), 'utf8')])
        writeFileSync(dest, 'new')
      }
    })
    expect(await upload.handleUpload(await as('admin', { update: true, delete: true }), fields({ title: 'T', author: 'A', overwrite: '1' }), [file('a.mp3'), file('b.mp3')])).toEqual({ kind: 'status', status: 200 })
    expect(seen).toEqual([['a.mp3', 'old'], ['a.mp3', 'old']])
    expect(readdirSync(join(root, 'A/T')).sort()).toEqual(['a.mp3', 'b.mp3'])
    expect(readFileSync(join(root, 'A/T/a.mp3'), 'utf8')).toBe('new')
  })

  test('a failed move into an existing folder removes only the files this request created', async () => {
    const { upload, root, as, fields, file } = await uploadSetup()
    mkdirSync(join(root, 'A/T'), { recursive: true })
    writeFileSync(join(root, 'A/T/old.mp3'), 'old')
    expect(await upload.handleUpload(await as('admin'), fields({ title: 'T', author: 'A' }), [file('a.mp3'), file('b.mp3', '', true)])).toEqual({ kind: 'status', status: 500 })
    expect([existsSync(join(root, 'A/T/old.mp3')), existsSync(join(root, 'A/T/a.mp3')), existsSync(join(root, 'A/T/b.mp3'))]).toEqual([true, false, false])
  })

  describe('two uploads of the same book at once', () => {
    /** An upload by an admin whose copies wait for `go`; `entered` resolves once its first copy is asked for. */
    async function racing() {
      const setup = await uploadSetup()
      const admin = await setup.as('admin', { update: true, delete: true })
      const start = (names: string[], content: string, options: { overwrite?: boolean; fail?: boolean; early?: boolean; title?: string } = {}) => {
        const entered = Promise.withResolvers<void>()
        const go = Promise.withResolvers<void>()
        const files = names.map((name) => ({
          name,
          mv: async (dest: string) => {
            if (options.early) writeFileSync(dest, content)
            entered.resolve()
            await go.promise
            if (options.fail) throw Object.assign(new Error('disk full'), { code: 'ENOSPC' })
            writeFileSync(dest, content)
          }
        }))
        const done = setup.upload.handleUpload(admin, setup.fields({ title: options.title ?? 'T', author: 'A', ...(options.overwrite ? { overwrite: '1' } : {}) }), files)
        return { entered: entered.promise, go: go.resolve, done: done.then((result) => ('status' in result ? result.status : 0)) }
      }
      const book = join(setup.root, 'A/T')
      const content = () => Object.fromEntries(readdirSync(book).sort().map((name) => [name, readFileSync(join(book, name), 'utf8')]))
      return { ...setup, start, book, content }
    }

    test.each([
      ['finds the names taken', false, 409],
      ['runs into a full disk', true, 500]
    ])('the first one, which made the folder, %s: the files of the second one, already confirmed, stay', async (_, fail, status) => {
      const { start, content } = await racing()
      const a = start(['1.mp3', '2.mp3'], 'A', { fail })
      await a.entered
      const b = start(['1.mp3', '2.mp3'], 'B')
      b.go()
      expect(await b.done).toBe(200)
      a.go()
      expect(await a.done).toBe(status)
      expect(content()).toEqual({ '1.mp3': 'B', '2.mp3': 'B' })
    })

    test('an overwriting one that fails after it replaced a confirmed file does not remove that name', async () => {
      const { start, content, book } = await racing()
      const a = start(['1.mp3'], 'A')
      await a.entered
      const b = start(['1.mp3', '2.mp3'], 'B', { overwrite: true })
      await b.entered
      a.go()
      expect(await a.done).toBe(200)
      mkdirSync(join(book, '2.mp3')) // in the way of the second file of B
      b.go()
      expect(await b.done).toBe(500)
      expect(readdirSync(book).sort()).toEqual(['1.mp3', '2.mp3'])
      expect(readFileSync(join(book, '1.mp3'), 'utf8')).toBe('B')
    })

    test('an overwriting one that is confirmed keeps its files when the other one, which made the folder, fails', async () => {
      const { start, content } = await racing()
      const a = start(['1.mp3', '2.mp3'], 'A')
      await a.entered
      const b = start(['2.mp3'], 'B', { overwrite: true })
      b.go()
      expect(await b.done).toBe(200)
      a.go()
      expect(await a.done).toBe(409)
      expect(content()).toEqual({ '2.mp3': 'B' })
    })

    test('the folder stays for the other one, which has not started to copy yet', async () => {
      const { start, content } = await racing()
      const a = start(['1.mp3'], 'A', { fail: true })
      await a.entered
      const b = start(['1.mp3'], 'B')
      await b.entered
      a.go()
      expect(await a.done).toBe(500)
      b.go()
      expect(await b.done).toBe(200)
      expect(content()).toEqual({ '1.mp3': 'B' })
    })

    test('both fail: the folders the first one made go with the last one', async () => {
      const { start, root } = await racing()
      const a = start(['1.mp3'], 'A', { fail: true })
      await a.entered
      const b = start(['1.mp3'], 'B', { fail: true, early: true })
      await b.entered
      a.go()
      expect(await a.done).toBe(500)
      b.go()
      expect(await b.done).toBe(500)
      expect(readdirSync(root)).toEqual([])
    })

    test('a mount that hangs holds up only the uploads into that folder', async () => {
      const { start, content } = await racing()
      const rename = fsPromises.rename
      const reached = Promise.withResolvers<void>()
      const release = Promise.withResolvers<void>()
      const spy = spyOn(fsPromises, 'rename').mockImplementation(async (from, to) => {
        if (String(to).endsWith('/A/T/1.mp3')) {
          reached.resolve()
          await release.promise
        }
        return rename(from, to)
      })
      try {
        const a = start(['1.mp3'], 'A')
        a.go()
        await reached.promise
        const other = start(['1.mp3'], 'B', { title: 'Other' })
        other.go()
        expect(await Promise.race([other.done, Bun.sleep(1000).then(() => 'held up')])).toBe(200)
        release.resolve()
        expect(await a.done).toBe(200)
        expect(content()).toEqual({ '1.mp3': 'A' })
      } finally {
        release.resolve()
        spy.mockRestore()
      }
    })

    test('the folder stays when the other one is already copying into it', async () => {
      const { start, content } = await racing()
      const a = start(['1.mp3'], 'A', { fail: true })
      await a.entered
      const b = start(['1.mp3'], 'B', { early: true })
      await b.entered
      a.go()
      expect(await a.done).toBe(500)
      b.go()
      expect(await b.done).toBe(200)
      expect(content()).toEqual({ '1.mp3': 'B' })
    })
  })

  test('a name taken while the files were copied: 409, and only that file is there', async () => {
    const { upload, root, as, fields, file } = await uploadSetup()
    const last = file('b.mp3')
    const files = [file('a.mp3'), { ...last, mv: async (dest: string) => (await last.mv(dest), writeFileSync(join(root, 'A/T/b.mp3'), 'not ours')) }]
    expect(await upload.handleUpload(await as('admin'), fields({ title: 'T', author: 'A' }), files)).toMatchObject({ kind: 'json', status: 409 })
    expect(readdirSync(join(root, 'A/T'))).toEqual(['b.mp3'])
    expect(readFileSync(join(root, 'A/T/b.mp3'), 'utf8')).toBe('not ours')
  })

  test('an existing folder needs update permission: 403 "Forbidden" as text/plain', async () => {
    const { upload, root, as, fields, file } = await uploadSetup()
    mkdirSync(join(root, 'A/T'), { recursive: true })
    expect(await upload.handleUpload(await as('user', { upload: true }), fields({ title: 'T', author: 'A' }), [file('a.mp3')])).toEqual({ kind: 'text', status: 403, message: 'Forbidden' })
  })

  test('a library the user cannot access: 403', async () => {
    const { upload, as, fields, file } = await uploadSetup()
    const user = await as('user', { upload: true, accessAllLibraries: false, librariesAccessible: [] })
    expect(await upload.handleUpload(user, fields({ title: 'T' }), [file('a.mp3')])).toEqual({ kind: 'status', status: 403 })
  })
})
