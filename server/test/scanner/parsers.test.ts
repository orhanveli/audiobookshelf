import { heapStats } from 'bun:jsc'
import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseAbMetadataJson } from '../../src/scanner/parsers/abmetadata'
import { parseComicInfoMetadata } from '../../src/scanner/parsers/comic-info'
import { parseNfoMetadata } from '../../src/scanner/parsers/nfo'
import { dedupeNames, nameToLastFirst, parse } from '../../src/scanner/parsers/name-string'
import { parseOpfMetadataJson, parseOpfMetadataXML } from '../../src/scanner/parsers/opf'
import { parseOverdriveMediaMarkersAsChapters } from '../../src/scanner/parsers/overdrive-markers'
import { parseSeriesString } from '../../src/scanner/parsers/series-string'
import { cutText } from '../../src/scanner/log-text'
import { silenceConsole, warningsOf } from './log-lines'

// Legacy modules are the oracle: run in-process on the same input (plan 3 scanner, parity method).
// @ts-expect-error legacy CommonJS, no types
const legacyName = (await import('../../../legacy/server/utils/parsers/parseNameString')).default as { parse(s: unknown): unknown; nameToLastFirst(s: string): string; dedupeNames(n: unknown): string[] }
// @ts-expect-error legacy CommonJS, no types
const legacySeries = (await import('../../../legacy/server/utils/parsers/parseSeriesString')).default as { parse(s: unknown): unknown }
// @ts-expect-error legacy CommonJS, no types
const legacyOpf = (await import('../../../legacy/server/utils/parsers/parseOpfMetadata')).default as { parseOpfMetadataXML(x: string): Promise<unknown>; parseOpfMetadataJson(j: unknown): unknown }
// @ts-expect-error legacy CommonJS, no types
const legacyComicInfo = (await import('../../../legacy/server/utils/parsers/parseComicInfoMetadata')).default as { parse(j: unknown): unknown }
// @ts-expect-error legacy CommonJS, no types
const legacyNfo = (await import('../../../legacy/server/utils/parsers/parseNfoMetadata')).default as { parseNfoMetadata(t: string): unknown }
// @ts-expect-error legacy CommonJS, no types
const legacyOverdrive = (await import('../../../legacy/server/utils/parsers/parseOverdriveMediaMarkers')).default as { parseOverdriveMediaMarkersAsChapters(a: unknown[]): unknown }
// @ts-expect-error legacy CommonJS, no types
const legacyAbMetadata = (await import('../../../legacy/server/utils/generators/abmetadataGenerator')).default as { parseJson(t: string, m: string): unknown }

const FIXTURES = join(import.meta.dir, '../fixtures/scanner')
const fixture = (name: string) => readFileSync(join(FIXTURES, name), 'utf8')

silenceConsole()

const heapAfterGc = () => {
  Bun.gc(true)
  return heapStats().heapSize + heapStats().extraMemorySize
}

const NAME_CASES = ['Smith, John & Doe, Jane', 'John Smith, Jane Doe', 'Plato', 'Le Guin, Ursula K.; Tolkien', '']
const SERIES_CASES = ['Series A #1', 'Series A #1.5', 'Series #', 'No Number', '#3']

describe('oracle: same results as legacy', () => {
  test.each(NAME_CASES)('parseNameString.parse(%p)', (s) => {
    expect(parse(s)).toEqual(legacyName.parse(s) as ReturnType<typeof parse>)
  })

  test.each(NAME_CASES.filter(Boolean))('nameToLastFirst(%p)', (s) => {
    expect(nameToLastFirst(s)).toBe(legacyName.nameToLastFirst(s))
  })

  test.each(SERIES_CASES)('parseSeriesString(%p)', (s) => {
    expect(parseSeriesString(s)).toEqual(legacySeries.parse(s) as ReturnType<typeof parseSeriesString>)
  })

  test('parseSeriesString on non-strings', () => {
    for (const s of [null, undefined, 3, {}]) expect(parseSeriesString(s)).toEqual(legacySeries.parse(s) as null)
  })

  test.each(['book.opf', 'book-no-title.opf'])('parseOpfMetadataXML(%s)', async (name) => {
    const xml = fixture(name)
    const port = await parseOpfMetadataXML(xml)
    expect(port).not.toBeNull()
    expect(port).toEqual((await legacyOpf.parseOpfMetadataXML(xml)) as typeof port)
    // Same key order as legacy's object.
    expect(Object.keys(port!)).toEqual(Object.keys((await legacyOpf.parseOpfMetadataXML(xml)) as object))
  })

  test('book.opf description is stripped of every tag (script, onerror, javascript: link)', async () => {
    const opf = await parseOpfMetadataXML(fixture('book.opf'))
    expect(opf!.description).not.toMatch(/<|onerror|javascript:/)
  })

  test('meta tags named like members every object inherits: same result as legacy, kept as plain keys', async () => {
    const names = ['__proto__', 'constructor', 'toString', 'calibre:series']
    const json = () => ({ package: { metadata: [{ 'dc:title': ['T'], meta: names.map((name) => ({ $: { name, content: 'x' } })) }] } })
    const parsed = json()
    expect(parseOpfMetadataJson(parsed)).toEqual(legacyOpf.parseOpfMetadataJson(json()) as ReturnType<typeof parseOpfMetadataJson>)
    expect(Object.keys(parsed.package.metadata[0]!.meta)).toEqual(names)
  })

  test('book-no-title.opf: no title, no throw', async () => {
    const opf = await parseOpfMetadataXML(fixture('book-no-title.opf'))
    expect(opf!.title).toBeNull()
  })

  test('parseOpfMetadataXML on XML that does not parse: null and the [xmlToJSON] Error line', async () => {
    const xml = '<package><metadata></package'
    const port = await warningsOf(() => parseOpfMetadataXML(xml))
    const legacy = await warningsOf(() => legacyOpf.parseOpfMetadataXML(xml))
    expect(port.result).toBeNull()
    expect(legacy.result).toBeNull()
    expect(port.lines).toEqual(legacy.lines)
    expect(port.lines[0]!.slice(0, 2)).toEqual(['ERROR:', '[xmlToJSON] Error'])
  })

  test('parseOpfMetadataJson on objects with no package or no metadata', () => {
    for (const json of [{}, { package: {} }, { package: { metadata: [] } }, { 'ns0:package': { 'ns0:metadata': [{}] } }]) {
      expect(parseOpfMetadataJson(structuredClone(json))).toEqual(legacyOpf.parseOpfMetadataJson(structuredClone(json)) as null)
    }
  })

  test.each(['<package><metadata/></package>', '<package><metadata>text</metadata></package>', '<ns0:package><ns0:metadata/></ns0:package>'])('parseOpfMetadataXML(%s): nothing found, no throw', async (xml) => {
    const port = await parseOpfMetadataXML(xml)
    expect(port).toEqual((await legacyOpf.parseOpfMetadataXML(xml)) as typeof port)
    expect(port).toMatchObject({ title: null, authors: [], series: [] })
  })

  // Difference (porting/scanner.md, upstream #5728): legacy looks for the prefix of `package`, or none.
  test.each([
    ['package', 'opf:metadata', 'opf:meta'],
    ['package', 'metadata', 'opf:meta'],
    ['package', 'opf:metadata', 'meta'],
    ['ns0:package', 'opf:metadata', 'x:meta']
  ])('<%s> with <%s> and <%s>: found whatever the prefix', async (pkg, metadata, meta) => {
    const xml = `<${pkg}><${metadata}><dc:title>T</dc:title><dc:creator id="c">A</dc:creator><${meta} refines="#c" property="role">aut</${meta}><${meta} name="calibre:series" content="S"/><${meta} name="calibre:series_index" content="2"/></${metadata}></${pkg}>`
    expect((await legacyOpf.parseOpfMetadataXML(xml)) ?? {}).not.toMatchObject({ title: 'T', authors: ['A'] })
    expect(await parseOpfMetadataXML(xml)).toMatchObject({ title: 'T', authors: ['A'], series: [{ name: 'S', sequence: '2' }] })
  })

  // Security fix (porting/scanner.md): legacy throws out of the scan.
  test.each([
    ['"One"', []],
    ['5', []],
    ['{"a":1}', []],
    ['[1, " One ", {"a":2}, null, ["x"]]', ['One']]
  ])('calibre narrators that are not a list of names: %s', async (value, narrators) => {
    const xml = `<package><metadata><dc:title>T</dc:title><meta name="calibre:user_metadata:#narrators" content="${`{"#value#":${value}}`.replaceAll('"', '&quot;')}"/></metadata></package>`
    await expect(legacyOpf.parseOpfMetadataXML(xml)).rejects.toThrow(TypeError)
    expect(await parseOpfMetadataXML(xml)).toMatchObject({ title: 'T', narrators })
  })

  // Fix (porting/scanner.md): legacy throws, and its caller drops the comic's cover too.
  test('ComicInfo values with attributes or child elements are left out', () => {
    const element = { $: { lang: 'en' }, _: 'X' }
    for (const key of ['Series', 'Number', 'Summary']) {
      const json = { ComicInfo: { Series: ['S'], Number: ['1'], Summary: ['D'], [key]: [element] } }
      expect(() => legacyComicInfo.parse(json)).toThrow(TypeError)
      const expected = { Series: { title: null, series: [], description: 'D' }, Number: { title: 'S', series: [{ name: 'S', sequence: null }], description: 'D' }, Summary: { title: 'S 1', series: [{ name: 'S', sequence: '1' }], description: null } }
      expect(parseComicInfoMetadata(json)).toEqual(expected[key as keyof typeof expected])
    }
  })

  test.each(['book.nfo', 'book-html.nfo'])('parseNfoMetadata(%s)', (name) => {
    const text = fixture(name)
    const port = parseNfoMetadata(text)
    expect(port).toEqual(legacyNfo.parseNfoMetadata(text) as typeof port)
    expect(Object.keys(port!)).toEqual(Object.keys(legacyNfo.parseNfoMetadata(text) as object))
  })

  test('parseOverdriveMediaMarkersAsChapters(overdrive-tags.json)', () => {
    const files = JSON.parse(fixture('overdrive-tags.json'))
    const port = parseOverdriveMediaMarkersAsChapters(files)
    expect(port).not.toBeNull()
    const legacy = legacyOverdrive.parseOverdriveMediaMarkersAsChapters(JSON.parse(fixture('overdrive-tags.json'))) as NonNullable<typeof port>
    expect(port).toEqual(legacy)
    // Chapters are stored as JSON, so key order (id, start, title, end) is visible.
    port!.forEach((chapter, i) => expect(Object.keys(chapter)).toEqual(Object.keys(legacy[i]!)))
  })

  test('parseOverdriveMediaMarkersAsChapters: no markers, a marker that does not parse, fewer markers than files', () => {
    const files = JSON.parse(fixture('overdrive-tags.json'))
    const cases = [
      [{ duration: 1, metaTags: {} }],
      [files[0], { duration: 2, metaTags: { tagOverdriveMediaMarker: '<Markers><Marker>' } }],
      [files[0], { duration: 2, metaTags: {} }]
    ]
    for (const c of cases) expect(parseOverdriveMediaMarkersAsChapters(structuredClone(c))).toEqual(legacyOverdrive.parseOverdriveMediaMarkersAsChapters(structuredClone(c)) as null)
  })

  // Security fix (porting/scanner.md): legacy throws out of the scan.
  test.each(['<Marker><Name>A</Name></Marker>', '<Marker>text</Marker>', '<Marker/>', '<Marker><Name>A</Name><Time a="1">0:01</Time></Marker>', '<Marker><Name><b/></Name><Time>0:01</Time></Marker>', '<Marker a="1"><Name>A</Name><Time>0:01</Time></Marker>'])('parseOverdriveMediaMarkersAsChapters: unreadable markers (%s) are no markers', (marker) => {
    const good = JSON.parse(fixture('overdrive-tags.json'))[0]
    const bad = { duration: 5, metaTags: { tagOverdriveMediaMarker: `<Markers><Marker><Name>Good</Name><Time>0:00</Time></Marker>${marker}</Markers>` } }
    for (const files of [[bad], [good, bad], [bad, good]]) {
      expect(() => legacyOverdrive.parseOverdriveMediaMarkersAsChapters(structuredClone(files))).toThrow(TypeError)
      expect(parseOverdriveMediaMarkersAsChapters(structuredClone(files))).toBeNull()
    }
  })

  test('parseOverdriveMediaMarkersAsChapters: odd markers legacy can read', () => {
    // No name, a repeated name, a time that is no number, and a sub-chapter without a time (dropped before its time is read).
    for (const marker of ['<Marker><Time>1:00</Time></Marker>', '<Marker><Name>A</Name><Name>B</Name><Time>1:00</Time></Marker>', '<Marker><Name>A</Name><Time>x</Time></Marker>', '<Marker><Name>A (continued)</Name></Marker>']) {
      const files = [{ duration: 5, metaTags: { tagOverdriveMediaMarker: `<Markers>${marker}</Markers>` } }]
      expect(parseOverdriveMediaMarkersAsChapters(structuredClone(files))).toEqual(legacyOverdrive.parseOverdriveMediaMarkersAsChapters(structuredClone(files)) as null)
    }
  })

  for (const mediaType of ['book', 'podcast', 'ebook']) {
    test(`parseAbMetadataJson(metadata.json, ${mediaType}): same result and same warning lines`, async () => {
      const text = fixture('metadata.json')
      const port = await warningsOf(() => parseAbMetadataJson(text, mediaType))
      const legacy = await warningsOf(() => legacyAbMetadata.parseJson(text, mediaType))
      expect(port.result).toEqual(legacy.result as typeof port.result)
      if (port.result) expect(Object.keys(port.result)).toEqual(Object.keys(legacy.result as object))
      // The fixture always warns (book: genres, abridged; podcast: genres; ebook: invalid media type), so the capture is live.
      expect(port.lines.length).toBeGreaterThan(0)
      expect(port.lines).toEqual(legacy.lines)
    })
  }

  test('parseAbMetadataJson: old nested "metadata" format and bad chapters', async () => {
    const texts = [
      JSON.stringify({ metadata: { title: 'Old', feedUrl: 'https://f', imageUrl: 'https://i', itunesPageUrl: 'https://p', type: 'serial', series: ['S #1'] }, tags: ['a'] }),
      JSON.stringify({ title: 'T', chapters: null }),
      JSON.stringify({ title: 'T', chapters: { a: 1 } }),
      JSON.stringify({ title: 'T', chapters: [{ start: 0, end: null, title: 'x' }] }),
      JSON.stringify({ chapters: [{ start: 'x', end: 1, title: 'x' }] }),
      JSON.stringify({ title: 'T', chapters: [{ start: 0, end: 1, title: '' }] })
    ]
    for (const mediaType of ['book', 'podcast']) {
      for (const text of texts) {
        const port = await warningsOf(() => parseAbMetadataJson(text, mediaType))
        const legacy = await warningsOf(() => legacyAbMetadata.parseJson(text, mediaType))
        expect(port.result).toEqual(legacy.result as typeof port.result)
        expect(port.lines).toEqual(legacy.lines)
      }
    }
  })

  // Fix (porting/scanner.md): legacy prints the whole value, which may be most of the file.
  test.each(['start', 'end', 'title'])('parseAbMetadataJson: a huge chapter %s is not logged whole', async (key) => {
    const chapter = { start: 0, end: 1, title: 'T', [key]: Array(50_000).fill('x') }
    const { result, lines } = await warningsOf(() => parseAbMetadataJson(JSON.stringify({ title: 'Book', chapters: [chapter] }), 'book'))
    expect(result).toEqual({ title: 'Book' })
    expect(lines).toHaveLength(1)
    expect(lines[0]![1]).toStartWith(`[abmetadataGenerator] Invalid chapter ${key}`)
    expect(lines[0]![1]).toHaveLength(10_000)
  })

  test('cutText: 10,000 characters, a real copy that does not keep the whole text in memory', () => {
    expect(cutText('short \ud800')).toBe('short \ud800')
    const heapBefore = heapAfterGc()
    const kept = Array.from({ length: 20 }, (_, i) => cutText(String(i % 10).repeat(5_000_000)))
    expect(kept.every((text) => text.length === 10_000)).toBe(true)
    expect(heapAfterGc() - heapBefore).toBeLessThan(20_000_000)
    expect(kept).toHaveLength(20)
  })

  test("metadata-bad.json: null and legacy's error line", async () => {
    const text = fixture('metadata-bad.json')
    const port = await warningsOf(() => parseAbMetadataJson(text, 'book'))
    const legacy = await warningsOf(() => legacyAbMetadata.parseJson(text, 'book'))
    expect(port.result).toBeNull()
    expect(legacy.result).toBeNull()
    expect(port.lines).toEqual(legacy.lines)
    expect(port.lines[0]!.slice(0, 2)).toEqual(['ERROR:', '[abmetadataGenerator] Invalid metadata.json JSON'])
  })
})

// Ported from legacy/test/server/utils/parsers/parseNameString.test.js, assertions unchanged.
describe('parseNameString', () => {
  describe('parse', () => {
    test('returns null if nameString is empty', () => {
      const result = parse('')
      expect(result).toBeNull()
    })

    test('parses single name in First Last format', () => {
      const result = parse('John Smith')
      expect(result!.names).toEqual(['John Smith'])
    })

    test('parses single name in Last, First format', () => {
      const result = parse('Smith, John')
      expect(result!.names).toEqual(['John Smith'])
    })

    test('parses multiple names separated by &', () => {
      const result = parse('John Smith & Jane Doe')
      expect(result!.names).toEqual(['John Smith', 'Jane Doe'])
    })

    test('parses multiple names separated by "and"', () => {
      const result = parse('John Smith and Jane Doe')
      expect(result!.names).toEqual(['John Smith', 'Jane Doe'])
    })

    test('parses multiple names separated by comma and "and"', () => {
      const result = parse('John Smith, Jane Doe and John Doe')
      expect(result!.names).toEqual(['John Smith', 'Jane Doe', 'John Doe'])
    })

    test('parses multiple names separated by semicolon', () => {
      const result = parse('John Smith; Jane Doe')
      expect(result!.names).toEqual(['John Smith', 'Jane Doe'])
    })

    test('parses multiple names in Last, First format', () => {
      const result = parse('Smith, John, Doe, Jane')
      expect(result!.names).toEqual(['John Smith', 'Jane Doe'])
    })

    test('parses multiple names with single word name', () => {
      const result = parse('John Smith, Jones, James Doe, Ludwig von Mises')
      expect(result!.names).toEqual(['John Smith', 'Jones', 'James Doe', 'Ludwig von Mises'])
    })

    test('parses multiple names with single word name listed first (semicolon separator)', () => {
      const result = parse('Jones; John Smith; James Doe; Ludwig von Mises')
      expect(result!.names).toEqual(['Jones', 'John Smith', 'James Doe', 'Ludwig von Mises'])
    })

    test('handles names with suffixes', () => {
      const result = parse('Smith, John Jr.')
      expect(result!.names).toEqual(['John Jr. Smith'])
    })

    test('handles compound last names', () => {
      const result = parse('von Mises, Ludwig')
      expect(result!.names).toEqual(['Ludwig von Mises'])
    })

    test('handles Chinese/Japanese/Korean names', () => {
      const result = parse('张三, 李四')
      expect(result!.names).toEqual(['张三', '李四'])
    })

    test('removes duplicate names', () => {
      const result = parse('John Smith & John Smith')
      expect(result!.names).toEqual(['John Smith'])
    })

    test('filters out empty names', () => {
      const result = parse('John Smith,')
      expect(result!.names).toEqual(['John Smith'])
    })
  })

  describe('dedupeNames', () => {
    test('trims, drops blanks, and keeps the first spelling of an exact repeat', () => {
      expect(dedupeNames(['  Stephen King ', 'Stephen King', '', '   ', 'stephen king'])).toEqual(['Stephen King', 'stephen king'])
    })

    test('preserves order and ignores non-strings', () => {
      expect(dedupeNames(['Amy Yao', null, 'Amy Yao', 3, 'Raymond Chandler'])).toEqual(['Amy Yao', 'Raymond Chandler'])
    })

    test('returns an empty array for non-arrays', () => {
      expect(dedupeNames(null)).toEqual([])
    })
  })

  describe('nameToLastFirst', () => {
    test('converts First Last to Last, First format', () => {
      const result = nameToLastFirst('John Smith')
      expect(result).toBe('Smith, John')
    })

    test('returns last name only when no first name', () => {
      const result = nameToLastFirst('Smith')
      expect(result).toBe('Smith')
    })

    test('handles names with middle names', () => {
      const result = nameToLastFirst('John Middle Smith')
      expect(result).toBe('Smith, John Middle')
    })
  })
})

// Ported from legacy/test/server/utils/parsers/parseNfoMetadata.test.js, assertions unchanged.
describe('parseNfoMetadata', () => {
  test('returns null if nfoText is empty', () => {
    const result = parseNfoMetadata('')
    expect(result).toBeNull()
  })

  test('parses title', () => {
    const nfoText = 'Title: The Great Gatsby'
    const result = parseNfoMetadata(nfoText)
    expect(result!.title).toBe('The Great Gatsby')
  })

  test('parses title with subtitle', () => {
    const nfoText = 'Title: The Great Gatsby: A Novel'
    const result = parseNfoMetadata(nfoText)
    expect(result!.title).toBe('The Great Gatsby')
    expect(result!.subtitle).toBe('A Novel')
  })

  test('does not split title on bare colon without space', () => {
    const nfoText = 'Title: 10:04'
    const result = parseNfoMetadata(nfoText)
    expect(result!.title).toBe('10:04')
    expect(result!.subtitle).toBeUndefined()
  })

  test('does not split title on colon between words without space', () => {
    const nfoText = 'Title: Making the Mission:Impossible Movies'
    const result = parseNfoMetadata(nfoText)
    expect(result!.title).toBe('Making the Mission:Impossible Movies')
    expect(result!.subtitle).toBeUndefined()
  })

  test('parses authors', () => {
    const nfoText = 'Author: F. Scott Fitzgerald'
    const result = parseNfoMetadata(nfoText)
    expect(result!.authors).toEqual(['F. Scott Fitzgerald'])
  })

  test('parses multiple authors', () => {
    const nfoText = 'Author: John Steinbeck, Ernest Hemingway'
    const result = parseNfoMetadata(nfoText)
    expect(result!.authors).toEqual(['John Steinbeck', 'Ernest Hemingway'])
  })

  test('parses narrators', () => {
    const nfoText = 'Read by: Jake Gyllenhaal'
    const result = parseNfoMetadata(nfoText)
    expect(result!.narrators).toEqual(['Jake Gyllenhaal'])
  })

  test('parses multiple narrators', () => {
    const nfoText = 'Read by: Jake Gyllenhaal, Kate Winslet'
    const result = parseNfoMetadata(nfoText)
    expect(result!.narrators).toEqual(['Jake Gyllenhaal', 'Kate Winslet'])
  })

  test('parses series name', () => {
    const nfoText = 'Series Name: Harry Potter'
    const result = parseNfoMetadata(nfoText)
    expect(result!.series).toBe('Harry Potter')
  })

  test('parses genre', () => {
    const nfoText = 'Genre: Fiction'
    const result = parseNfoMetadata(nfoText)
    expect(result!.genres).toEqual(['Fiction'])
  })

  test('parses multiple genres', () => {
    const nfoText = 'Genre: Fiction, Historical'
    const result = parseNfoMetadata(nfoText)
    expect(result!.genres).toEqual(['Fiction', 'Historical'])
  })

  test('parses tags', () => {
    const nfoText = 'Tags: mystery, thriller'
    const result = parseNfoMetadata(nfoText)
    expect(result!.tags).toEqual(['mystery', 'thriller'])
  })

  test('parses year from various date fields', () => {
    const nfoText = 'Release Date: 2021-05-01\nBook Copyright: 2021\nRecording Copyright: 2021'
    const result = parseNfoMetadata(nfoText)
    expect(result!.publishedYear).toBe('2021')
  })

  test('parses position in series', () => {
    const nfoText = 'Position in Series: 2'
    const result = parseNfoMetadata(nfoText)
    expect(result!.sequence).toBe('2')
  })

  test('parses abridged flag', () => {
    const nfoText = 'Abridged: No'
    const result = parseNfoMetadata(nfoText)
    expect(result!.abridged).toBe(false)

    const nfoText2 = 'Unabridged: Yes'
    const result2 = parseNfoMetadata(nfoText2)
    expect(result2!.abridged).toBe(false)
  })

  test('parses publisher', () => {
    const nfoText = 'Publisher: Penguin Random House'
    const result = parseNfoMetadata(nfoText)
    expect(result!.publisher).toBe('Penguin Random House')
  })

  test('parses ASIN', () => {
    const nfoText = 'ASIN: B08X5JZJLH'
    const result = parseNfoMetadata(nfoText)
    expect(result!.asin).toBe('B08X5JZJLH')
  })

  test('parses language', () => {
    const nfoText = 'Language: eng'
    const result = parseNfoMetadata(nfoText)
    expect(result!.language).toBe('eng')

    const nfoText2 = 'lang: deu'
    const result2 = parseNfoMetadata(nfoText2)
    expect(result2!.language).toBe('deu')
  })

  test('parses description', () => {
    const nfoText = "Book Description\n=========\nThis is a book.\n It's good"
    const result = parseNfoMetadata(nfoText)
    expect(result!.description).toBe("This is a book.\n It's good")
  })

  test('no value', () => {
    const nfoText = 'Title:'
    const result = parseNfoMetadata(nfoText)
    expect(result!.title).toBeUndefined()
  })

  test('no year value', () => {
    const nfoText = 'Date:0'
    const result = parseNfoMetadata(nfoText)
    expect(result!.publishedYear).toBeUndefined()
  })
})

// Ported from legacy/test/server/utils/parsers/parseOpfMetadata.test.js, assertions unchanged.
describe('parseOpfMetadata - test series', () => {
  test('test one series', async () => {
    const opf = `
            <?xml version='1.0' encoding='UTF-8'?>
            <package xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:opf="http://www.idpf.org/2007/opf" xml:lang="en" version="3.0" unique-identifier="bookid">
              <metadata>
                  <meta name="calibre:series" content="Serie"/>
                  <meta name="calibre:series_index" content="1"/>
              </metadata>
            </package>
        `
    const parsedOpf = await parseOpfMetadataXML(opf)
    expect(parsedOpf!.series).toEqual([{ name: 'Serie', sequence: '1' }])
  })

  test('test more then 1 series - in correct order', async () => {
    const opf = `
            <?xml version='1.0' encoding='UTF-8'?>
            <package xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:opf="http://www.idpf.org/2007/opf" xml:lang="en" version="3.0" unique-identifier="bookid">
              <metadata>
                  <meta name="calibre:series" content="Serie 1"/>
                  <meta name="calibre:series_index" content="1"/>
                  <meta name="calibre:series" content="Serie 2"/>
                  <meta name="calibre:series_index" content="2"/>
                  <meta name="calibre:series" content="Serie 3"/>
                  <meta name="calibre:series_index" content="3"/>
              </metadata>
            </package>
        `
    const parsedOpf = await parseOpfMetadataXML(opf)
    expect(parsedOpf!.series).toEqual([
      { name: 'Serie 1', sequence: '1' },
      { name: 'Serie 2', sequence: '2' },
      { name: 'Serie 3', sequence: '3' }
    ])
  })

  test('test messed order of series content and index', async () => {
    const opf = `
            <?xml version='1.0' encoding='UTF-8'?>
            <package xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:opf="http://www.idpf.org/2007/opf" xml:lang="en" version="3.0" unique-identifier="bookid">
              <metadata>
                  <meta name="calibre:series" content="Serie 1"/>
                  <meta name="calibre:series_index" content="1"/>
                  <meta name="calibre:series_index" content="2"/>
                  <meta name="calibre:series_index" content="3"/>
                  <meta name="calibre:series" content="Serie 3"/>
              </metadata>
            </package>
        `
    const parsedOpf = await parseOpfMetadataXML(opf)
    expect(parsedOpf!.series).toEqual([
      { name: 'Serie 1', sequence: '1' },
      { name: 'Serie 3', sequence: null }
    ])
  })

  test('test different values of series content and index', async () => {
    const opf = `
            <?xml version='1.0' encoding='UTF-8'?>
            <package xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:opf="http://www.idpf.org/2007/opf" xml:lang="en" version="3.0" unique-identifier="bookid">
              <metadata>
                  <meta name="calibre:series" content="Serie 1"/>
                  <meta name="calibre:series_index"/>
                  <meta name="calibre:series" content="Serie 2"/>
                  <meta name="calibre:series_index" content="abc"/>
                  <meta name="calibre:series" content="Serie 3"/>
                  <meta name="calibre:series_index" content=""/>
              </metadata>
            </package>
        `
    const parsedOpf = await parseOpfMetadataXML(opf)
    expect(parsedOpf!.series).toEqual([
      { name: 'Serie 1', sequence: null },
      { name: 'Serie 2', sequence: 'abc' },
      { name: 'Serie 3', sequence: null }
    ])
  })

  test('test empty series content', async () => {
    const opf = `
            <?xml version='1.0' encoding='UTF-8'?>
            <package xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:opf="http://www.idpf.org/2007/opf" xml:lang="en" version="3.0" unique-identifier="bookid">
              <metadata>
                  <meta name="calibre:series" content=""/>
                  <meta name="calibre:series_index" content=""/>
              </metadata>
            </package>
        `
    const parsedOpf = await parseOpfMetadataXML(opf)
    expect(parsedOpf!.series).toEqual([])
  })

  test('test series and index using an xml namespace', async () => {
    const opf = `
            <?xml version='1.0' encoding='UTF-8'?>
            <ns0:package xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:opf="http://www.idpf.org/2007/opf" xml:lang="en" version="3.0" unique-identifier="bookid">
              <ns0:metadata>
                  <ns0:meta name="calibre:series" content="Serie 1"/>
                  <ns0:meta name="calibre:series_index" content=""/>
              </ns0:metadata>
            </ns0:package>
        `
    const parsedOpf = await parseOpfMetadataXML(opf)
    expect(parsedOpf!.series).toEqual([{ name: 'Serie 1', sequence: null }])
  })

  test('test series and series index not directly underneath', async () => {
    const opf = `
            <?xml version='1.0' encoding='UTF-8'?>
            <package xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:opf="http://www.idpf.org/2007/opf" xml:lang="en" version="3.0" unique-identifier="bookid">
              <metadata>
                  <meta name="calibre:series" content="Serie 1"/>
                  <meta name="calibre:title_sort" content="Test Title"/>
                  <meta name="calibre:series_index" content="1"/>
              </metadata>
            </package>
        `
    const parsedOpf = await parseOpfMetadataXML(opf)
    expect(parsedOpf!.series).toEqual([{ name: 'Serie 1', sequence: '1' }])
  })

  test('test author is parsed from refines meta', async () => {
    const opf = `
        <package version="3.0" unique-identifier="uuid_id" prefix="rendition: http://www.idpf.org/vocab/rendition/#" xmlns="http://www.idpf.org/2007/opf">
          <metadata>
            <dc:creator id="create1">Nevil Shute</dc:creator>
            <meta refines="#create1" property="role" scheme="marc:relators">aut</meta>
            <meta refines="#create1" property="file-as">Shute, Nevil</meta>
          </metadata>
        </package>
      `
    const parsedOpf = await parseOpfMetadataXML(opf)
    expect(parsedOpf!.authors).toEqual(['Nevil Shute'])
  })
})
