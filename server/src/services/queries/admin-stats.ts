import type { Database } from 'bun:sqlite'

const pad = (n: number, width = 2) => String(n).padStart(width, '0')

/**
 * Legacy's `createdAt` bound `` `${year}-01-01` ``, as Sequelize writes it for a DATE column: moment reads the date-only
 * string as local midnight and formats it in UTC (`YYYY-MM-DD HH:mm:ss.SSS +00:00`); a year that is not an integer gives
 * moment's `Invalid date`, which then compares as text. moment's `YYYY` writes a year above 9999 as `+10000`.
 */
export function yearStart(year: number): string {
  if (!/^\d+$/.test(String(year))) return 'Invalid date'
  const d = new Date(0)
  d.setFullYear(year, 0, 1)
  d.setHours(0, 0, 0, 0)
  const y = d.getUTCFullYear()
  return `${y > 9999 ? `+${y}` : pad(y, 4)}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}.${pad(d.getUTCMilliseconds(), 3)} +00:00`
}

export interface BookAddedRow {
  id: string
  title: string
  coverPath: string | null
  duration: number | null
  libraryItemId: string
  size: number | null
}

export interface SessionStatsRow {
  timeListening: number | null
  mediaMetadata: string | null
}

/** Legacy `adminStats.getBooksAddedForYear`: books created in the year that have a library item, in random order (`order: random()`). */
export function booksAddedForYear(sqlite: Database, year: number): BookAddedRow[] {
  return sqlite
    .query<BookAddedRow, [string, string]>(
      `SELECT b.id, b.title, b.coverPath, b.duration, li.id AS libraryItemId, li.size
       FROM books b JOIN libraryItems li ON li.mediaId = b.id AND li.mediaType = 'book'
       WHERE b.createdAt >= ? AND b.createdAt < ? ORDER BY random()`
    )
    .all(yearStart(year), yearStart(year + 1))
}

/** Legacy `adminStats.getNumAuthorsAddedForYear`. */
export function numAuthorsAddedForYear(sqlite: Database, year: number): number {
  return sqlite.query<{ n: number }, [string, string]>('SELECT count(*) AS n FROM authors WHERE createdAt >= ? AND createdAt < ?').get(yearStart(year), yearStart(year + 1))!.n
}

/** Legacy `adminStats.getListeningSessionsForYear`, the two columns the stats read (table order, no ORDER BY). */
export function listeningSessionsForYear(sqlite: Database, year: number): SessionStatsRow[] {
  return sqlite.query<SessionStatsRow, [string, string]>('SELECT timeListening, mediaMetadata FROM playbackSessions WHERE createdAt >= ? AND createdAt < ?').all(yearStart(year), yearStart(year + 1))
}

/**
 * Legacy's totals over every book "added this year or earlier". Its SQL is `li.createdAt < ":nextYear-01-01"`: Sequelize
 * does not replace inside double quotes, and SQLite reads the unknown identifier as the text ':nextYear-01-01', which every
 * date sorts before. So the totals cover all books whatever the year; ported as is (porting/admin.md).
 */
export function bookTotals(sqlite: Database): { totalSize: number | null; totalDuration: number | null; totalItems: number } {
  return sqlite.query<{ totalSize: number | null; totalDuration: number | null; totalItems: number }, []>(`SELECT SUM(li.size) AS totalSize, SUM(b.duration) AS totalDuration, COUNT(*) AS totalItems FROM libraryItems li, books b WHERE b.id = li.mediaId AND li.mediaType = 'book' AND li.createdAt < ':nextYear-01-01'`).get()!
}

/** Legacy `adminStats.getTotalSize` rows: size and item count per media type. */
export function sizeByMediaType(sqlite: Database): { mediaType: string; totalSize: number | null; numItems: number }[] {
  return sqlite.query<{ mediaType: string; totalSize: number | null; numItems: number }, []>('SELECT li.mediaType, SUM(li.size) AS totalSize, COUNT(*) AS numItems FROM libraryItems li group by li.mediaType').all()
}

/** Legacy `adminStats.getNumAudioFiles` parts. */
export function audioFileCounts(sqlite: Database): { numBookAudioFiles: number | null; numPodcastEpisodes: number } {
  const books = sqlite.query<{ n: number | null }, []>('SELECT SUM(json_array_length(b.audioFiles)) AS n FROM books b').get()!.n
  const episodes = sqlite.query<{ n: number }, []>('SELECT count(*) AS n FROM podcastEpisodes').get()!.n
  return { numBookAudioFiles: books, numPodcastEpisodes: episodes }
}
