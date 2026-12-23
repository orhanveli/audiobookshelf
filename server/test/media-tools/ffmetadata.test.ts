import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ChapterObject } from '../../src/db/json-types'
import { escapeFFMetadataValue, ffMetadataObject, generateFFMetadata, writeFFMetadataFile } from '../../src/media-tools/ffmetadata'
import { bookAuthorName } from '../../src/serializers/book'
import type { BookExpanded, LibraryItemExpanded } from '../../src/services/library-items'
import { useTempDir } from '../auth/helpers'
import { loadFixtureItem } from '../helpers/fixture-items'

// @ts-expect-error legacy CommonJS, no types
const legacy = (await import('../../../legacy/server/utils/ffmpegHelpers')).default as {
  getFFMetadataObject(libraryItem: unknown, audioFilesLength: number): Record<string, string>
  generateFFMetadata(metadata: Record<string, string>, chapters: ChapterObject[] | null): string
  writeFFMetadataFile(metadata: Record<string, string>, chapters: ChapterObject[] | null, path: string): Promise<boolean>
}

/** What legacy's `getFFMetadataObject` reads from the Sequelize item: the book's columns, `authorName` getter, `series[].bookSeries`. */
const legacyShaped = (item: LibraryItemExpanded) => ({ ...item, media: { ...item.media, authorName: bookAuthorName(item.media as BookExpanded) } })
const book = (item: LibraryItemExpanded) => item.media as BookExpanded

// Values ffmetadata must escape, and text it must keep.
const HOSTILE = "it's; a=b #1 \\ back\nslash ü -lead"

describe('ffMetadataObject', () => {
  useTempDir()

  for (const slug of ['book-solo', 'book-1'] as const) {
    test(`deep-equals legacy getFFMetadataObject, keys in order, for fixture ${slug}`, async () => {
      const { item } = await loadFixtureItem(slug)
      const ours = ffMetadataObject(item, 1)
      const theirs = legacy.getFFMetadataObject(legacyShaped(item), 1)
      expect(Object.keys(ours)).toEqual(Object.keys(theirs))
      expect(ours).toEqual(theirs)
    })
  }

  test('a book with subtitle, two series (one without sequence), no genres, no publisher', async () => {
    const { item } = await loadFixtureItem('book-solo')
    const series = (name: string, sequence: string | null) => ({ ...book(item).series[0]!, name, bookSeries: { ...book(item).series[0]?.bookSeries!, sequence } })
    const odd: LibraryItemExpanded = {
      ...item,
      media: { ...book(item), subtitle: 'A Subtitle', genres: null, publisher: null, series: [series('First Series', '2'), series('Second Series', null)] }
    }
    const ours = ffMetadataObject(odd, 3)
    const theirs = legacy.getFFMetadataObject(legacyShaped(odd), 3)
    expect(Object.keys(ours)).toEqual(Object.keys(theirs))
    expect(ours).toEqual(theirs)
    expect(ours.grouping).toBe('First Series #2; Second Series')
    expect(ours.album).toBe(`${book(item).title}: A Subtitle`)
    expect(ours).not.toHaveProperty('genre')
    expect(ours).not.toHaveProperty('publisher')
  })
})

describe('generateFFMetadata', () => {
  const metadata = { title: HOSTILE, artist: 'A = B; C', album: '', comment: 'line1\nline2#', TRACKTOTAL: '2' }
  const chapters: ChapterObject[] = [
    { id: 0, start: 0, end: 12.3456, title: HOSTILE },
    { id: 1, start: 12.3456, end: 30.0009, title: '' },
    { id: 2, start: 30.0009, end: 61, title: 'Ünïcode = ; # \\' }
  ]

  test("equals legacy's string for escaped values and chapter titles", () => {
    expect(generateFFMetadata(metadata, chapters)).toBe(legacy.generateFFMetadata(metadata, chapters))
  })

  test("equals legacy's string with chapters null", () => {
    expect(generateFFMetadata(metadata, null)).toBe(legacy.generateFFMetadata(metadata, null))
  })

  test('escapeFFMetadataValue escapes ; = newline \\ # as legacy', () => {
    expect(escapeFFMetadataValue(HOSTILE)).toBe("it's\\; a\\=b \\#1 \\\\ back\\\nslash ü -lead")
  })
})

describe('writeFFMetadataFile', () => {
  let dir: string
  let quiet: ReturnType<typeof spyOn>[]
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'abs-ffmetadata-'))
    quiet = (['debug', 'error'] as const).map((m) => spyOn(console, m).mockImplementation(() => {}))
  })
  afterEach(() => {
    for (const s of quiet) s.mockRestore()
    rmSync(dir, { recursive: true, force: true })
  })

  test('writes the generated content and resolves true', async () => {
    const path = join(dir, 'ffmetadata.txt')
    expect(await writeFFMetadataFile({ title: HOSTILE }, null, path)).toBe(true)
    expect(readFileSync(path, 'utf8')).toBe(legacy.generateFFMetadata({ title: HOSTILE }, null))
  })

  test('into a missing directory resolves false, as legacy', async () => {
    const path = join(dir, 'missing', 'ffmetadata.txt')
    expect(await legacy.writeFFMetadataFile({ title: 'x' }, null, path)).toBe(false)
    expect(await writeFFMetadataFile({ title: 'x' }, null, path)).toBe(false)
  })
})
