// The book library that `capture-legacy-scan.ts` lets legacy scan and `test/scanner/book-scanner.test.ts` scans with the port, and how both read the result.
import type { Database } from 'bun:sqlite'
import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { writeBackupZip } from '../../helpers/backup-zip'

const MEDIA = join(import.meta.dir, '../media')
const CONTRACT_BOOKS = join(import.meta.dir, '../../../../contract/fixtures/media/books')

const EPUB = {
  'META-INF/container.xml': '<container><rootfiles><rootfile full-path="content.opf"/></rootfiles></container>',
  'content.opf':
    '<package xmlns:dc="http://purl.org/dc/elements/1.1/"><metadata><dc:title>The Epub</dc:title><dc:creator>Ann Author</dc:creator><dc:description>&lt;p&gt;Text&lt;script&gt;alert(1)&lt;/script&gt;&lt;/p&gt;</dc:description></metadata><manifest><item id="i" href="cover.jpg" media-type="image/jpeg"/></manifest></package>',
  'cover.jpg': 'epub cover'
}

const TWO_AUTHORS = { title: 'Two Authors', authors: ['Author Two', 'New Writer'], narrators: ['A Reader'], series: ['Series A #2', 'Other Series'], genres: ['Fantasy'], tags: ['tagged'], publishedYear: '1987', publisher: 'A Press', language: 'en' }

function write(path: string, content: string | Buffer): void {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, content)
}

/** The contract fixture's three books and five more. `A Mixed` is scanned after `Author Two`, so that author exists by then. */
export async function buildBooks(dir: string): Promise<void> {
  cpSync(CONTRACT_BOOKS, dir, { recursive: true, preserveTimestamps: true })
  // One author exists by then, the other is new.
  write(join(dir, 'A Mixed/Two Authors/metadata.json'), JSON.stringify(TWO_AUTHORS))
  copyFileSync(join(MEDIA, 'tiny.mp3'), join(dir, 'A Mixed/Two Authors/01.mp3'))
  // Chapters and an embedded png cover.
  mkdirSync(join(dir, 'Zed/Chapters'), { recursive: true })
  copyFileSync(join(MEDIA, 'tiny-chapters.m4b'), join(dir, 'Zed/Chapters/book.m4b'))
  // The epub is preferred and holds a cover; the pdf is supplementary.
  write(join(dir, 'Zed/Epub/a.pdf'), 'pdf')
  await writeBackupZip(join(dir, 'Zed/Epub/book.epub'), EPUB) // stored: a deflated size depends on the zlib version
  copyFileSync(join(MEDIA, 'tiny-chapters.m4b'), join(dir, 'Root Book.m4b'))
  // No usable media: ignored.
  write(join(dir, 'Zed/Broken/bad.mp3'), 'not audio')
}

export function changeBooks(dir: string): void {
  rmSync(join(dir, 'Author One/Series A/Book 1/02.mp3'))
  rmSync(join(dir, 'Author Two/Book Solo/cover.jpg'))
  write(join(dir, 'Author Three/Ebook Only/book.mobi'), 'mobi')
  write(join(dir, 'A Mixed/Two Authors/metadata.json'), JSON.stringify({ ...TWO_AUTHORS, authors: ['Author Two', 'Renamed Writer'], series: ['Series A #3', 'Third Series #1'], genres: ['Fantasy', 'Humor'], subtitle: 'Changed' }))
  copyFileSync(join(MEDIA, 'tiny.mp3'), join(dir, 'Zed/Epub/01.mp3'))
  // Replaced by rename, as an embed does: same path, new inode.
  copyFileSync(join(MEDIA, 'tiny-chapters.m4b'), join(dir, 'Root Book.m4b.tmp'))
  renameSync(join(dir, 'Root Book.m4b.tmp'), join(dir, 'Root Book.m4b'))
}

export const SCAN_EVENTS = ['author_added', 'authors_num_books_updated', 'author_removed', 'series_removed']

/** Rounded: ffprobe versions differ in the fraction. */
const SECONDS = new Set(['duration', 'start', 'end'])
const TIMES = new Set(['mtimeMs', 'ctimeMs', 'birthtimeMs', 'addedAt', 'updatedAt'])
const JSON_COLUMNS = new Set(['libraryFiles', 'extraData', 'narrators', 'audioFiles', 'ebookFile', 'chapters', 'tags', 'genres'])
const DATE = /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d\.\d{3} \+00:00$/

type Row = Record<string, unknown>

/** Reads a scanned library with ids, inodes, times and roots replaced by placeholders. Keeps the ids it saw, for rows deleted later. */
export class ScanReader {
  private readonly names: Array<[value: string, placeholder: string]>

  constructor(
    private readonly db: Database,
    private readonly libraryId: string,
    private readonly metadataDir: string,
    libraryDir: string
  ) {
    const folder = db.query<{ id: string }, [string]>('SELECT id FROM libraryFolders WHERE libraryId = ?').get(libraryId)!
    this.names = [[libraryDir, '<LIBRARY>'], [metadataDir, '<METADATA>'], [libraryId, '<library>'], [folder.id, '<folder>']]
  }

  private name(id: unknown, placeholder: string): void {
    if (!this.names.some(([value]) => value === id)) this.names.push([id as string, placeholder])
  }

  private clean<T>(value: T): T {
    const text = JSON.stringify(value, (key, v) => {
      if (key === 'ino') return v ? '<ino>' : v
      if (key === 'lastScanVersion') return '<version>'
      if (SECONDS.has(key) && typeof v === 'number') return Math.round(v)
      if (TIMES.has(key) && typeof v === 'number') return '<ms>'
      return typeof v === 'string' && DATE.test(v) ? '<date>' : v
    })
    return JSON.parse(this.names.reduce((t, [from, to]) => t.replaceAll(from, to), text))
  }

  /** The library's rows, links in the order of their `createdAt`, and each item's stored metadata.json. */
  read() {
    const all = (sql: string, ...params: string[]) => this.db.query<Row, string[]>(sql).all(...params)
    const parsed = (row: Row) => Object.fromEntries(Object.entries(row).map(([key, value]) => [key, JSON_COLUMNS.has(key) && typeof value === 'string' && value !== 'null' ? JSON.parse(value) : value]))

    const authors = all('SELECT * FROM authors WHERE libraryId = ? ORDER BY name', this.libraryId)
    for (const author of authors) this.name(author.id, `<author ${author.name}>`)
    const series = all('SELECT * FROM series WHERE libraryId = ? ORDER BY name', this.libraryId)
    for (const se of series) this.name(se.id, `<series ${se.name}>`)
    const items = all('SELECT * FROM libraryItems WHERE libraryId = ? ORDER BY relPath', this.libraryId).map((item) => {
      this.name(item.id, `<item ${item.relPath}>`)
      this.name(item.mediaId, `<book ${item.relPath}>`)
      const bookId = item.mediaId as string
      const metadataFile = join(this.metadataDir, 'items', item.id as string, 'metadata.json')
      return {
        item: parsed(item),
        book: parsed(all('SELECT * FROM books WHERE id = ?', bookId)[0]!),
        authors: all('SELECT a.name FROM bookAuthors ba JOIN authors a ON a.id = ba.authorId WHERE ba.bookId = ? ORDER BY ba.createdAt, ba.rowid', bookId).map((a) => a.name),
        series: all('SELECT s.name, bs.sequence FROM bookSeries bs JOIN series s ON s.id = bs.seriesId WHERE bs.bookId = ? ORDER BY s.name', bookId),
        metadataFile: existsSync(metadataFile) ? JSON.parse(readFileSync(metadataFile, 'utf8')) : null
      }
    })
    return this.clean({ items, authors, series })
  }

  /** Call after `read`: the ids come from there. */
  events(events: Array<{ event: string; data: unknown }>) {
    for (const { event, data } of events) if (event === 'author_added') this.name((data as Row).id, `<author ${(data as Row).name}>`)
    const cleaned = this.clean(events) as Array<{ event: string; data: { authors?: Array<{ id: string }> } }>
    // Listed by author id, which is random.
    for (const { data } of cleaned) data.authors?.sort((a, b) => (a.id < b.id ? -1 : 1))
    return cleaned
  }
}
