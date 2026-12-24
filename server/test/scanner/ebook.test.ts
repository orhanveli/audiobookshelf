import { afterAll, beforeAll, describe, expect, setDefaultTimeout, spyOn, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import * as fsPromises from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { EBookFileObject } from '../../src/db/json-types'
import { extractCoverImage, parse, type EbookScanData } from '../../src/scanner/parsers/ebook'
import { buildEbooks, EBOOK_FIXTURES, zip } from '../fixtures/scanner/build-ebooks'
import { silenceConsole, warningsOf } from './log-lines'

// @ts-expect-error legacy CommonJS, no types
const legacy = (await import('../../../legacy/server/utils/parsers/parseEbookMetadata')).default as {
  parse(file: unknown): Promise<EbookScanData | null>
  extractCoverImage(data: unknown, out: string): Promise<boolean>
}

setDefaultTimeout(30_000) // legacy needs seconds on a slow machine to overflow the stack, and does not with a smaller document

const root = mkdtempSync(join(tmpdir(), 'abs-ebook-'))
const books = join(root, 'books')
const metadataPath = join(root, 'metadata')
const legacyGlobal = globalThis as { MetadataPath?: string }
const previousMetadataPath = legacyGlobal.MetadataPath
beforeAll(() => {
  mkdirSync(books)
  buildEbooks(books)
  legacyGlobal.MetadataPath = metadataPath
})
afterAll(() => {
  legacyGlobal.MetadataPath = previousMetadataPath
})
silenceConsole()

function ebookFile(name: string, ebookFormat = name.split('.').pop()!): EBookFileObject {
  const path = join(books, name)
  return { ino: '1', ebookFormat, addedAt: 0, updatedAt: 0, metadata: { filename: name, ext: `.${ebookFormat}`, path, relPath: name, size: 0, mtimeMs: 0, ctimeMs: 0, birthtimeMs: 0 } }
}

// `StreamZip.close()` is not awaited for a cbz, so its failure is logged a moment later.
const settled = async <T>(promise: Promise<T>) => {
  const result = await promise
  await Bun.sleep(5)
  return result
}

/** Runs the port and legacy on the same input: same result (key order included) and same WARN/ERROR lines. */
async function parseBoth(file: EBookFileObject) {
  const port = await warningsOf(() => settled(parse(file, metadataPath)))
  const old = await warningsOf(() => settled(legacy.parse(file)))
  expect(port).toEqual(old)
  expect(JSON.stringify(port.result)).toBe(JSON.stringify(old.result))
  return port
}

/** `prepare` puts something at the output path first. */
async function extractBoth(data: EbookScanData, prepare: (target: string) => void = () => {}) {
  const out = mkdtempSync(join(root, 'out-'))
  mkdirSync(join(out, 'port'))
  mkdirSync(join(out, 'legacy'))
  const target = join(out, 'port', 'cover.jpg')
  const legacyTarget = join(out, 'legacy', 'cover.jpg')
  prepare(target)
  prepare(legacyTarget)
  const port = await warningsOf(() => settled(extractCoverImage(data, target, metadataPath)))
  const old = await warningsOf(() => settled(legacy.extractCoverImage(data, legacyTarget)))
  expect(port.result).toBe(old.result)
  expect(JSON.parse(JSON.stringify(port.lines).replaceAll(target, legacyTarget))).toEqual(old.lines)
  const files = (dir: string) => readdirSync(join(out, dir), { recursive: true }).sort()
  expect(files('port')).toEqual(files('legacy'))
  if (existsSync(legacyTarget) && statSync(legacyTarget).isFile()) expect(readFileSync(target)).toEqual(readFileSync(legacyTarget))
  return { ...port, target }
}

describe('oracle: same results, files and log lines as legacy', () => {
  // bad-info.cbz differs on purpose, see the comics below.
  test.each(EBOOK_FIXTURES.filter((name) => name !== 'bad-info.cbz'))('%s', async (name) => {
    const { result } = await parseBoth(ebookFile(name))
    if (result) await extractBoth(result)
  })

  test('a file that does not exist', async () => {
    for (const name of ['gone.epub', 'gone.cbz', 'gone.cbr']) expect((await parseBoth(ebookFile(name))).result).toBeNull()
  })

  test('a comic whose extension is neither cbr nor cbz', async () => {
    expect((await parseBoth(ebookFile('comic.zip', 'cbz'))).result).toBeNull()
  })

  test('formats with no parser, and no file', async () => {
    expect(await parse(ebookFile('book.pdf'), metadataPath)).toBeNull()
    expect(await legacy.parse(ebookFile('book.pdf'))).toBeNull()
    expect(await parse(null, metadataPath)).toBeNull()
    expect(await extractCoverImage({ path: join(books, 'no-cover.epub'), ebookFormat: 'epub', metadata: null }, join(root, 'none.jpg'), metadataPath)).toBe(false)
  })
})

describe('epub', () => {
  test.each([
    ['book.epub', 'cover image'],
    ['cover-property.epub', 'cover image'],
    ['first-image.epub', 'first image']
  ])('%s: cover from the manifest', async (name, content) => {
    const { result } = await parseBoth(ebookFile(name))
    expect(result!.metadata!.title).toBe('Epub Title')
    const { result: extracted, target } = await extractBoth(result!)
    expect(extracted).toBe(true)
    expect(readFileSync(target, 'utf8')).toBe(content)
  })

  // Difference (porting/scanner.md, upstream #5728): legacy finds neither metadata nor cover.
  test('<opf:metadata> in a plain <package>: metadata, and the cover its <opf:meta> names', async () => {
    const image = (id: string) => `<item id="${id}" href="${id}.jpg" media-type="image/jpeg"/>`
    writeFileSync(join(books, 'prefixed.epub'), zip({
      'META-INF/container.xml': '<container><rootfiles><rootfile full-path="c.opf"/></rootfiles></container>',
      'c.opf': `<package><opf:metadata><dc:title>T</dc:title><opf:meta name="cover" content="second"/></opf:metadata><manifest>${image('first')}${image('second')}</manifest></package>`
    }))
    const file = ebookFile('prefixed.epub')
    expect((await warningsOf(() => legacy.parse(file))).result).toBeNull()
    expect(await parse(file, metadataPath)).toMatchObject({ metadata: { title: 'T' }, ebookCoverPath: 'second.jpg' })
  })

  test('not a zip: null, logged, no throw', async () => {
    const { result, lines } = await parseBoth(ebookFile('not-a-zip.epub'))
    expect(result).toBeNull()
    expect(lines).toEqual([
      ['ERROR:', `[parseEpubMetadata] Failed to extract META-INF/container.xml from epub at "${join(books, 'not-a-zip.epub')}"`, 'Error: Bad archive'],
      ['ERROR:', '[parseEpubMetadata] Failed to close zip', 'Error: Bad archive']
    ])
  })
})

// Security fix (porting/scanner.md): legacy copies and prints the document recursively. Very deep, the stack overflow leaves the scan;
// less deep, a file of a few hundred bytes gives a log line of many megabytes.
describe('epub documents too deep or too large to print', () => {
  const nested = (levels: number) => '<a>'.repeat(levels) + '</a>'.repeat(levels)
  const container = '<container><rootfiles><rootfile full-path="c.opf"/></rootfiles></container>'
  const manifest = '<manifest><item id="c" href="c.jpg" media-type="image/jpeg"/></manifest>'
  const withContainer = (content: string) => ({ 'META-INF/container.xml': `<container>${content}</container>` })
  const withPackage = (content: string) => ({ 'META-INF/container.xml': container, 'c.opf': `<package>${content}</package>` })
  const write = (files: Record<string, string>) => {
    writeFileSync(join(books, 'large.epub'), zip(files))
    return ebookFile('large.epub')
  }
  /** The document's text on the one line logged. */
  const loggedDocument = async (files: Record<string, string>) => {
    const { result, lines } = await warningsOf(() => parse(write(files), metadataPath))
    expect(result).toBeNull()
    expect(lines).toHaveLength(1)
    return lines[0]![2] as string
  }

  test.each([
    ['container', withContainer],
    ['package without metadata', withPackage]
  ])('%s', async (_name, files) => {
    for (const levels of [101, 3_000, 20_000]) expect(await loggedDocument(files(nested(levels)))).toBe('(nested too deeply to print)')
    await expect(legacy.parse(write(files(nested(20_000))))).rejects.toThrow(RangeError)

    // Wide: the start of legacy's text, or nothing of a document that is far too large.
    const wide = files('<a>x</a>'.repeat(2_000))
    const text = await loggedDocument(wide)
    const old = await warningsOf(() => legacy.parse(write(wide)))
    expect(text).toHaveLength(10_000)
    expect(text).toBe((old.lines[0]![2] as string).slice(0, 10_000))
    expect(await loggedDocument(files('<a>x</a>'.repeat(200_000)))).toBe('(too large to print)')
    expect(await loggedDocument(files(`<a>${'x'.repeat(2_000_000)}</a>`))).toBe('(too large to print)')
  })

  test('package with metadata: read as any other', async () => {
    const { result, lines } = await warningsOf(() => parse(write(withPackage(`<metadata><dc:title>Deep</dc:title>${nested(20_000)}</metadata>${manifest}`)), metadataPath))
    expect(result).toMatchObject({ ebookCoverPath: 'c.jpg', metadata: { title: 'Deep' } })
    expect(lines).toEqual([])
  })
})

describe('comics', () => {
  test.each([
    ['comic.cbz', 'Zip Series 3', 'page 2'],
    ['comic.cbr', 'Rar Series 7', 'cbr page 2']
  ])('%s: ComicInfo.xml, and the first page in natural order as cover', async (name, title, content) => {
    const { result } = await parseBoth(ebookFile(name))
    expect(result!.metadata!.title).toBe(title)
    expect(result!.ebookCoverPath).toBe('pages/2.jpg')
    const { target } = await extractBoth(result!)
    expect(readFileSync(target, 'utf8')).toBe(content)
    // Extracted files and their empty parent directories are gone from the temp dir.
    if (name.endsWith('.cbr')) {
      const left = readdirSync(join(metadataPath, 'tmp'))
      expect(left).not.toContain('pages')
      expect(left).not.toContain('ComicInfo.xml')
    }
  })

  // Fix (porting/scanner.md): legacy answers null for the whole comic.
  test('a ComicInfo.xml value with an attribute does not cost the comic its cover', async () => {
    writeFileSync(join(books, 'attribute.cbz'), zip({ 'ComicInfo.xml': '<ComicInfo><Series lang="en">S</Series><Summary>D</Summary></ComicInfo>', '1.jpg': 'page 1' }))
    expect(await legacy.parse(ebookFile('attribute.cbz'))).toBeNull()
    expect(await legacy.parse(ebookFile('bad-info.cbz'))).toBeNull()
    expect(await parse(ebookFile('bad-info.cbz'), metadataPath)).toMatchObject({ ebookCoverPath: '1.webp', metadata: { title: null, series: [], description: null } })
    expect(await parse(ebookFile('attribute.cbz'), metadataPath)).toMatchObject({ ebookCoverPath: '1.jpg', metadata: { title: null, series: [], description: 'D' } })
  })

  test('cbr cover replaces an existing file; other files in the temp dir stay', async () => {
    const tmp = join(metadataPath, 'tmp')
    mkdirSync(join(tmp, 'pages'), { recursive: true })
    writeFileSync(join(tmp, 'pages', 'other.txt'), 'other')
    const target = join(root, 'existing.jpg')
    writeFileSync(target, 'an old and longer cover')
    expect(await extractCoverImage({ path: join(books, 'comic.cbr'), ebookFormat: 'cbr', metadata: null, ebookCoverPath: 'pages/2.jpg' }, target, metadataPath)).toBe(true)
    expect(readFileSync(target, 'utf8')).toBe('cbr page 2')
    expect(readdirSync(join(tmp, 'pages'))).toEqual(['other.txt'])
  })

  test('a cbr cover that cannot be moved leaves what is at the output path', async () => {
    const odd = { path: join(books, 'odd.cbr'), ebookFormat: 'cbr', metadata: null, ebookCoverPath: 'x/a/../b.jpg' }
    const missingSource = await extractBoth(odd, (path) => writeFileSync(path, 'my cover'))
    expect(missingSource.result).toBe(false)
    expect(readFileSync(missingSource.target, 'utf8')).toBe('my cover')

    const comic = { path: join(books, 'comic.cbr'), ebookFormat: 'cbr', metadata: null, ebookCoverPath: 'pages/2.jpg' }
    const directory = await extractBoth(comic, (path) => {
      mkdirSync(path)
      writeFileSync(join(path, 'keep.txt'), 'keep')
    })
    expect(directory.result).toBe(false)
    expect(readFileSync(join(directory.target, 'keep.txt'), 'utf8')).toBe('keep')
  })

  test.each([
    ['EXDEV', true],
    ['EPERM', true],
    ['EACCES', false]
  ])('cbr cover when rename fails with %s: copied (another mount) %p', async (code, copied) => {
    const target = join(root, `rename-${code}.jpg`)
    const rename = spyOn(fsPromises, 'rename').mockRejectedValue(Object.assign(new Error(code), { code }))
    try {
      expect(await extractCoverImage({ path: join(books, 'comic.cbr'), ebookFormat: 'cbr', metadata: null, ebookCoverPath: 'pages/10.jpg' }, target, metadataPath)).toBe(copied)
      expect(rename).toHaveBeenCalledTimes(1)
    } finally {
      rename.mockRestore()
    }
    expect(existsSync(target) && readFileSync(target, 'utf8')).toBe(copied && 'cbr page 10')
    expect(existsSync(join(metadataPath, 'tmp', 'pages', '10.jpg'))).toBe(!copied)
  })

  test('cbr cover when rename and copyFile both fail with EPERM: streamed into place, as legacy', async () => {
    const target = join(root, 'streamed.jpg')
    const spies = (['rename', 'copyFile'] as const).map((name) => spyOn(fsPromises, name).mockRejectedValue(Object.assign(new Error('EPERM'), { code: 'EPERM' })))
    try {
      expect(await extractCoverImage({ path: join(books, 'comic.cbr'), ebookFormat: 'cbr', metadata: null, ebookCoverPath: 'pages/10.jpg' }, target, metadataPath)).toBe(true)
      for (const spy of spies) expect(spy).toHaveBeenCalledTimes(1)
    } finally {
      for (const spy of spies) spy.mockRestore()
    }
    expect(readFileSync(target, 'utf8')).toBe('cbr page 10')
    expect(existsSync(join(metadataPath, 'tmp', 'pages', '10.jpg'))).toBe(false)
  })

  test('cbz with an entry named ../evil.jpg is refused', async () => {
    const { result } = await parseBoth(ebookFile('evil.cbz'))
    expect(result).toBeNull()
    const data = { path: join(books, 'evil.cbz'), ebookFormat: 'cbz', metadata: null, ebookCoverPath: '../evil.jpg' }
    expect((await extractBoth(data)).result).toBe(false)
  })

  test('cbr entries named outside the temp dir are never written there', async () => {
    const data = { path: join(books, 'evil.cbr'), ebookFormat: 'cbr', metadata: null }
    // A leading ../ is dropped; the file goes to the asked output path only. The other name is refused (unrar has by then written
    // it as tmp/evil2.jpg, inside the temp dir, and legacy leaves it there too).
    expect((await extractBoth({ ...data, ebookCoverPath: '../evil.jpg' })).result).toBe(true)
    expect((await extractBoth({ ...data, ebookCoverPath: 'a/../../evil2.jpg' })).result).toBe(false)
    expect(readdirSync(metadataPath)).toEqual(['tmp'])
    expect(readdirSync(root)).not.toContain('evil.jpg')
    expect(readdirSync(join(metadataPath, 'tmp'))).not.toContain('evil.jpg')
  })
})

// Security fix (porting/scanner.md): legacy unpacks whatever the archive holds.
describe('entries that unpack to more than the limit', () => {
  const MB = 1024 * 1024
  const container = '<container><rootfiles><rootfile full-path="c.opf"/></rootfiles></container>'
  const packageDoc = (href: string) => `<package><metadata><dc:title>T</dc:title></metadata><manifest><item id="c" href="${href}" media-type="image/jpeg"/></manifest></package>`
  const padded = (xml: string, size: number) => xml + ' '.repeat(size - xml.length)
  const write = (name: string, content: Buffer) => {
    writeFileSync(join(books, name), content)
    return ebookFile(name)
  }
  /** comic.cbr with another unpacked size in the header of `name`. */
  const cbrWithSize = (name: string, size: number) => {
    const rar = readFileSync(join(books, 'comic.cbr'))
    const header = rar.subarray(rar.indexOf(name) - 32)
    header.writeUInt32LE(size, 11)
    header.writeUInt16LE(Bun.hash.crc32(header.subarray(2, header.readUInt16LE(5))) & 0xffff, 0)
    return rar
  }
  const tooLarge = (name: string, entry: string, size: number, limit: number) => ['WARN:', `[scanner] Not unpacking "${entry}" from "${join(books, name)}": ${size} bytes, the limit is ${limit}`]

  test('epub container and package document: 10 MB', async () => {
    const size = 10 * MB + 1
    for (const [entry, files] of [
      ['META-INF/container.xml', { 'META-INF/container.xml': padded(container, size), 'c.opf': packageDoc('c.jpg') }],
      ['c.opf', { 'META-INF/container.xml': container, 'c.opf': padded(packageDoc('c.jpg'), size) }]
    ] as const) {
      const { result, lines } = await warningsOf(() => parse(write('bomb.epub', zip(files)), metadataPath))
      expect(result).toBeNull()
      expect(lines[0]).toEqual(tooLarge('bomb.epub', entry, size, 10 * MB))
      expect(lines[1]!.slice(0, 2)).toEqual(['ERROR:', `[parseEpubMetadata] Failed to extract ${entry} from epub at "${join(books, 'bomb.epub')}"`])
      expect(lines).toHaveLength(2)
    }
  })

  test('ComicInfo.xml in a cbz and a cbr: 10 MB', async () => {
    const size = 10 * MB + 1
    for (const [name, content] of [
      ['bomb.cbz', zip({ 'ComicInfo.xml': padded('<ComicInfo/>', size), '1.jpg': 'page 1' })],
      ['bomb.cbr', cbrWithSize('ComicInfo.xml', size)]
    ] as const) {
      const { result, lines } = await warningsOf(() => parse(write(name, content), metadataPath))
      expect(result).toBeNull()
      expect(lines[0]).toEqual(tooLarge(name, 'ComicInfo.xml', size, 10 * MB))
      expect(lines[1]!.slice(0, 2)).toEqual(['ERROR:', `[parseComicMetadata] Failed to parse comic metadata at "${join(books, name)}"`])
    }
  })

  test('cover of an epub, a cbz and a cbr: 50 MB', async () => {
    const size = 50 * MB + 1
    const image = 'x'.repeat(size)
    write('bomb.epub', zip({ 'c.jpg': image, 'exact.jpg': image.slice(1) }))
    write('bomb.cbz', zip({ 'c.jpg': image }))
    write('bomb.cbr', cbrWithSize('pages/2.jpg', size))
    const out = mkdtempSync(join(root, 'bomb-'))
    const freshMetadata = mkdtempSync(join(root, 'metadata-'))
    const cover = (name: string, ebookCoverPath: string) => warningsOf(() => extractCoverImage({ path: join(books, name), ebookFormat: name.split('.')[1]!, metadata: null, ebookCoverPath }, join(out, 'cover.jpg'), freshMetadata))
    for (const [name, entry] of [['bomb.epub', 'c.jpg'], ['bomb.cbz', 'c.jpg'], ['bomb.cbr', 'pages/2.jpg']] as const) {
      const { result, lines } = await cover(name, entry)
      expect(result).toBe(false)
      expect(lines[0]).toEqual(tooLarge(name, entry, size, 50 * MB))
      expect(readdirSync(out)).toEqual([])
    }
    expect(readdirSync(join(freshMetadata, 'tmp'))).toEqual([])

    expect((await cover('bomb.epub', 'exact.jpg')).result).toBe(true)
    expect(statSync(join(out, 'cover.jpg')).size).toBe(50 * MB)
  })

  test('a cover path that names a directory: the zip reader unpacks all of it, so all of it counts', async () => {
    const half = 'x'.repeat(26 * MB)
    write('bomb.epub', zip({ 'img/a.jpg': half, 'img/b.jpg': half }))
    const out = mkdtempSync(join(root, 'bomb-'))
    const { result, lines } = await warningsOf(() => extractCoverImage({ path: join(books, 'bomb.epub'), ebookFormat: 'epub', metadata: null, ebookCoverPath: 'img' }, join(out, 'cover.jpg'), metadataPath))
    expect(result).toBe(false)
    expect(lines[0]).toEqual(tooLarge('bomb.epub', 'img', 52 * MB, 50 * MB))
    expect(readdirSync(out)).toEqual([])
  })

  test('epub entries named __proto__ are limited like any other', async () => {
    const files = (content: string) => ({ 'META-INF/container.xml': container.replace('c.opf', '__proto__'), ['__proto__']: content })
    const documentSize = 10 * MB + 1
    const parsed = await warningsOf(() => parse(write('bomb.epub', zip(files(padded(packageDoc('c.jpg'), documentSize)))), metadataPath))
    expect(parsed.result).toBeNull()
    expect(parsed.lines[0]).toEqual(tooLarge('bomb.epub', '__proto__', documentSize, 10 * MB))
    expect((await parse(write('proto.epub', zip(files(packageDoc('c.jpg')))), metadataPath))!.metadata!.title).toBe('T')

    const coverSize = 50 * MB + 1
    write('bomb.epub', zip({ ['__proto__']: 'x'.repeat(coverSize) }))
    const out = mkdtempSync(join(root, 'bomb-'))
    const cover = await warningsOf(() => extractCoverImage({ path: join(books, 'bomb.epub'), ebookFormat: 'epub', metadata: null, ebookCoverPath: '__proto__' }, join(out, 'cover.jpg'), metadataPath))
    expect(cover.result).toBe(false)
    expect(cover.lines[0]).toEqual(tooLarge('bomb.epub', '__proto__', coverSize, 50 * MB))
    expect(readdirSync(out)).toEqual([])
  })

  test('a directory that says less than the local header: no more than it says is unpacked', async () => {
    const lying = (files: Record<string, string>) => {
      const bytes = zip(files)
      bytes.writeUInt32LE(3, bytes.lastIndexOf('PK\x01\x02') + 24) // the last entry
      return bytes
    }
    const file = write('bomb.epub', lying({ 'META-INF/container.xml': container, 'c.opf': padded(packageDoc('c.jpg'), 10 * MB + 1) }))
    expect(await parse(file, metadataPath)).toBeNull()

    const image = lying({ 'c.jpg': 'x'.repeat(50 * MB + 1) })
    const out = mkdtempSync(join(root, 'bomb-'))
    for (const format of ['epub', 'cbz']) {
      write(`bomb.${format}`, image)
      const target = join(out, `${format}.jpg`)
      expect(await extractCoverImage({ path: join(books, `bomb.${format}`), ebookFormat: format, metadata: null, ebookCoverPath: 'c.jpg' }, target, metadataPath)).toBe(false)
      expect(existsSync(target) ? statSync(target).size : 0).toBeLessThanOrEqual(3)
    }
  })

  test('a very long path in container.xml is cut in the log', async () => {
    const files = { 'META-INF/container.xml': `<container><rootfiles><rootfile full-path="${'p'.repeat(100_000)}"/></rootfiles></container>` }
    const { result, lines } = await warningsOf(() => parse(write('bomb.epub', zip(files)), metadataPath))
    expect(result).toBeNull()
    expect(lines).toHaveLength(1)
    expect((lines[0]![1] as string).length).toBeLessThan(10_500)
  })
})
