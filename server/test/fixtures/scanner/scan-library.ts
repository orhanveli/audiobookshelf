// The book and podcast libraries that `capture-legacy-scan.ts` lets legacy scan and `test/scanner/{book,podcast}-scanner.test.ts` scan with the port, and how both read the result.
import type { Database } from 'bun:sqlite'
import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { writeBackupZip } from '../../helpers/backup-zip'

const MEDIA = join(import.meta.dir, '../media')
const CONTRACT_BOOKS = join(import.meta.dir, '../../../../contract/fixtures/media/books')
const CONTRACT_PODCASTS = join(import.meta.dir, '../../../../contract/fixtures/media/podcasts')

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

/** tiny.mp3 with these ID3 frames in place of its own. A key of more than four characters is a custom tag. Written by hand: the bytes ffmpeg writes depend on its version. */
export function taggedMp3(tags: Record<string, string>): Buffer {
  const synchsafe = (n: number) => Buffer.from([(n >> 21) & 127, (n >> 14) & 127, (n >> 7) & 127, n & 127])
  const header = (id: string, body: Buffer) => Buffer.concat([Buffer.from(id), synchsafe(body.length), Buffer.alloc(2), body])
  const frames = Object.entries(tags).map(([key, value]) => {
    if (key === 'COMM') return header(key, Buffer.from(`\x03eng\0${value}`))
    return key.length > 4 ? header('TXXX', Buffer.from(`\x03${key}\0${value}`)) : header(key, Buffer.from(`\x03${value}`))
  })
  const body = Buffer.concat(frames)
  const audio = readFileSync(join(MEDIA, 'tiny.mp3'))
  const oldTags = 10 + audio.subarray(6, 10).reduce((size, byte) => size * 128 + byte, 0)
  return Buffer.concat([Buffer.from('ID3\x04\0\0'), synchsafe(body.length), body, audio.subarray(oldTags)])
}

const HTML = '<p onclick="x()">Notes<script>alert(1)</script><img src=x onerror=alert(1)> <a href="javascript:alert(1)">link</a></p>'
const PILOT = { TIT2: 'Pilot', TALB: 'The Tagged Show', TPE1: 'A Host', TCON: 'Comedy/News', TDRC: '2020-01-02', TIT3: '<b>Sub</b><script>alert(1)</script>', COMM: HTML, TPOS: '1', TRCK: '3', 'episode-type': 'bonus', 'podcast-type': 'serial', 'itunes-id': '42', language: 'en' }
const SHOW = { tags: ['tagged'], title: 'The Show', author: 'Host', description: HTML, releaseDate: '2020-01-01', genres: ['Comedy'], feedURL: 'https://example.com/feed', imageURL: 'https://example.com/image', itunesPageURL: null, itunesId: '43', itunesArtistId: null, language: 'de', explicit: true }

/** The contract fixture's podcast and four more. */
export function buildPodcasts(dir: string): void {
  cpSync(CONTRACT_PODCASTS, dir, { recursive: true, preserveTimestamps: true })
  // Every episode and podcast tag, a season folder, a metadata.json and two images.
  write(join(dir, 'Tagged/pilot.mp3'), taggedMp3(PILOT))
  write(join(dir, 'Tagged/Season 2/second.mp3'), taggedMp3({ TIT2: 'Second', TDRC: 'no date', 'episode-type': 'other' }))
  write(join(dir, 'Tagged/metadata.json'), JSON.stringify(SHOW))
  write(join(dir, 'Tagged/art.png'), 'image')
  write(join(dir, 'Tagged/cover.jpg'), 'image')
  // Metadata from the tags alone, and a title from a file name.
  write(join(dir, 'Tags Only/pilot.mp3'), taggedMp3(PILOT))
  write(join(dir, 'Tags Only/z.No.Title.mp3'), taggedMp3({}))
  // Chapters and an embedded png cover.
  mkdirSync(join(dir, 'With Cover'))
  copyFileSync(join(MEDIA, 'tiny-chapters.m4b'), join(dir, 'With Cover/01.m4b'))
  // No usable media: ignored.
  write(join(dir, 'Broken/bad.mp3'), 'not audio')
}

/** New files come before removals: Linux may give a new file the inode of a deleted one, and a scan then takes it for that file, renamed. */
export function changePodcasts(dir: string): void {
  write(join(dir, 'Fixture Podcast/ep3.mp3'), taggedMp3({ TIT2: 'Episode Three', TDRC: '2021-03-04' }))
  // Replaced by rename: same path, new inode.
  write(join(dir, 'Fixture Podcast/ep1.tmp'), taggedMp3({ ...PILOT, TIT2: 'Episode One, again' }))
  renameSync(join(dir, 'Fixture Podcast/ep1.tmp'), join(dir, 'Fixture Podcast/ep1.mp3'))
  rmSync(join(dir, 'Fixture Podcast/ep2.mp3'))
  write(join(dir, 'Tagged/metadata.json'), JSON.stringify({ ...SHOW, title: 'A Changed Show', genres: ['Drama'], tags: [], explicit: false }))
  rmSync(join(dir, 'Tagged/cover.jpg'))
  renameSync(join(dir, 'Tags Only/z.No.Title.mp3'), join(dir, 'Tags Only/z.Renamed.mp3'))
  // The only episode is replaced: the podcast is left with the new one.
  write(join(dir, 'With Cover/02.mp3'), taggedMp3({}))
  rmSync(join(dir, 'With Cover/01.m4b'))
}

/** Between the scans a user has played these and put them in these playlists. `changePodcasts` removes the first; the second playlist is left empty. */
export const PLAYED_EPISODES = ['Episode Two', 'Episode One', 'Pilot']
export const PLAYLISTS: Record<string, string[]> = { 'Scan List': ['Episode Two', 'Episode One'], 'Scan Single': ['Episode Two'] }
export const PLAYLIST_EVENTS = ['playlist_updated', 'playlist_removed']

export const SCAN_EVENTS = ['author_added', 'authors_num_books_updated', 'author_removed', 'series_removed']

/** Rounded: ffprobe versions differ in the fraction. */
const SECONDS = new Set(['duration', 'start', 'end'])
const TIMES = new Set(['mtimeMs', 'ctimeMs', 'birthtimeMs', 'addedAt', 'updatedAt'])
const JSON_COLUMNS = new Set(['libraryFiles', 'extraData', 'narrators', 'audioFiles', 'ebookFile', 'chapters', 'tags', 'genres', 'audioFile'])
const DATE = /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d\.\d{3} \+00:00$/

type Row = Record<string, unknown>
const parsed = (row: Row) => Object.fromEntries(Object.entries(row).map(([key, value]) => [key, JSON_COLUMNS.has(key) && typeof value === 'string' && value !== 'null' ? JSON.parse(value) : value]))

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

  private all(sql: string, ...params: string[]): Row[] {
    return this.db.query<Row, string[]>(sql).all(...params)
  }

  private metadataFile(itemId: unknown) {
    const path = join(this.metadataDir, 'items', itemId as string, 'metadata.json')
    return existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : null
  }

  /** The library's rows, links in the order of their `createdAt`, and each item's stored metadata.json. */
  read() {
    const all = this.all.bind(this)
    const authors = all('SELECT * FROM authors WHERE libraryId = ? ORDER BY name', this.libraryId)
    for (const author of authors) this.name(author.id, `<author ${author.name}>`)
    const series = all('SELECT * FROM series WHERE libraryId = ? ORDER BY name', this.libraryId)
    for (const se of series) this.name(se.id, `<series ${se.name}>`)
    const items = all('SELECT * FROM libraryItems WHERE libraryId = ? ORDER BY relPath', this.libraryId).map((item) => {
      this.name(item.id, `<item ${item.relPath}>`)
      this.name(item.mediaId, `<book ${item.relPath}>`)
      const bookId = item.mediaId as string
      return {
        item: parsed(item),
        book: parsed(all('SELECT * FROM books WHERE id = ?', bookId)[0]!),
        authors: all('SELECT a.name FROM bookAuthors ba JOIN authors a ON a.id = ba.authorId WHERE ba.bookId = ? ORDER BY ba.createdAt, ba.rowid', bookId).map((a) => a.name),
        series: all('SELECT s.name, bs.sequence FROM bookSeries bs JOIN series s ON s.id = bs.seriesId WHERE bs.bookId = ? ORDER BY s.name', bookId),
        metadataFile: this.metadataFile(item.id)
      }
    })
    return this.clean({ items, authors, series })
  }

  /** The rows of a podcast library, each item's stored metadata.json, and what users keep of its episodes (`null` title: the episode is gone). */
  readPodcasts() {
    const items = this.all('SELECT * FROM libraryItems WHERE libraryId = ? ORDER BY relPath', this.libraryId).map((item) => {
      this.name(item.id, `<item ${item.relPath}>`)
      this.name(item.mediaId, `<podcast ${item.relPath}>`)
      const episodes = this.all('SELECT * FROM podcastEpisodes WHERE podcastId = ? ORDER BY rowid', item.mediaId as string)
      for (const episode of episodes) this.name(episode.id, `<episode ${episode.title}>`)
      return { item: parsed(item), podcast: parsed(this.all('SELECT * FROM podcasts WHERE id = ?', item.mediaId as string)[0]!), episodes: episodes.map(parsed), metadataFile: this.metadataFile(item.id) }
    })
    const playlistItems = this.all('SELECT p.name, pmi."order", e.title FROM playlists p JOIN playlistMediaItems pmi ON pmi.playlistId = p.id LEFT JOIN podcastEpisodes e ON e.id = pmi.mediaItemId WHERE p.libraryId = ? ORDER BY p.name, pmi."order"', this.libraryId)
    const progress = this.all('SELECT e.title FROM mediaProgresses mp JOIN podcasts p ON p.id = mp.podcastId JOIN libraryItems li ON li.mediaId = p.id LEFT JOIN podcastEpisodes e ON e.id = mp.mediaItemId WHERE li.libraryId = ? ORDER BY e.title', this.libraryId)
    return this.clean({ items, playlistItems, progress })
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
