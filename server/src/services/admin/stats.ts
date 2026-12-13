import type { Database } from 'bun:sqlite'
import { access } from 'node:fs/promises'
import { logger } from '../../lib/logger'
import { audioFileCounts, bookTotals, booksAddedForYear, listeningSessionsForYear, numAuthorsAddedForYear, sizeByMediaType } from '../queries/admin-stats'

const pathExists = (path: string) =>
  access(path).then(
    () => true,
    () => false
  )

type TimeMap = Record<string, number>
const top = (map: TimeMap, key: 'name' | 'genre') =>
  Object.keys(map)
    .map((k) => ({ [key]: k, time: Math.round(map[k]!) }))
    .sort((a, b) => b.time - a.time)
    .slice(0, 3)

/** Legacy `StatsController` + `utils/queries/adminStats.js`. */
export class StatsService {
  constructor(private readonly deps: { sqlite: Database }) {}

  /**
   * Legacy `getStatsForYear`. Null where legacy throws while it tallies the sessions' `mediaMetadata` (an author that is
   * null, a genre that is not a string, a list that is not an array): its async handler rejects and the process exits.
   */
  async getStatsForYear(year: number): Promise<Record<string, unknown> | null> {
    const { sqlite } = this.deps
    const booksAdded = booksAddedForYear(sqlite, year)
    let totalBooksAddedSize = 0
    let totalBooksAddedDuration = 0
    const booksWithCovers: string[] = []
    for (const book of booksAdded) {
      // The first 25 (in random order) whose cover file exists.
      if (book.coverPath && !booksWithCovers.includes(book.libraryItemId) && booksWithCovers.length < 25 && (await pathExists(book.coverPath))) {
        booksWithCovers.push(book.libraryItemId)
      }
      if (book.duration && !Number.isNaN(book.duration)) totalBooksAddedDuration += book.duration
      if (book.size && !Number.isNaN(book.size)) totalBooksAddedSize += book.size
    }

    const numAuthorsAdded = numAuthorsAddedForYear(sqlite, year)

    // Plain objects as in legacy: `Object.keys` lists integer-like names first.
    const authorListeningMap: TimeMap = {}
    const narratorListeningMap: TimeMap = {}
    const genreListeningMap: TimeMap = {}
    const listeningSessions = listeningSessionsForYear(sqlite, year)
    let totalListeningTime = 0
    try {
      for (const row of listeningSessions) {
        const time = row.timeListening || 0
        const meta = (typeof row.mediaMetadata === 'string' ? JSON.parse(row.mediaMetadata) : row.mediaMetadata) as any
        totalListeningTime += time
        ;(meta?.authors || []).forEach((au: any) => {
          if (!authorListeningMap[au.name]) authorListeningMap[au.name] = 0
          authorListeningMap[au.name] = authorListeningMap[au.name]! + time
        })
        ;(meta?.narrators || []).forEach((narrator: any) => {
          if (!narratorListeningMap[narrator]) narratorListeningMap[narrator] = 0
          narratorListeningMap[narrator] = narratorListeningMap[narrator]! + time
        })
        // Legacy drops "audiobook" / "audio book" genres.
        const genres = (meta?.genres || []).filter((g: any) => g && !g.toLowerCase().includes('audiobook') && !g.toLowerCase().includes('audio book'))
        genres.forEach((genre: any) => {
          if (!genreListeningMap[genre]) genreListeningMap[genre] = 0
          genreListeningMap[genre] = genreListeningMap[genre]! + time
        })
      }
    } catch (error) {
      if (error instanceof TypeError) {
        // Legacy's process exits here with a fatal line; a request must not stop the server (P2-R26).
        logger.error(`[adminStats] getStatsForYear ${year}: listening session tally failed`, error)
        return null
      }
      throw error
    }

    const totals = bookTotals(sqlite)
    return {
      numListeningSessions: listeningSessions.length,
      numBooksAdded: booksAdded.length,
      numAuthorsAdded,
      totalBooksAddedSize,
      totalBooksAddedDuration: Math.round(totalBooksAddedDuration),
      booksAddedWithCovers: booksWithCovers,
      totalBooksSize: totals.totalSize || 0,
      totalBooksDuration: totals.totalDuration || 0,
      totalListeningTime,
      numBooks: totals.totalItems || 0,
      topAuthors: top(authorListeningMap, 'name'),
      topNarrators: top(narratorListeningMap, 'name'),
      topGenres: top(genreListeningMap, 'genre')
    }
  }

  /** Legacy `getServerStats` (`getTotalSize` + `getNumAudioFiles`). */
  getServerStats(): Record<string, unknown> {
    const rows = sizeByMediaType(this.deps.sqlite)
    const book = rows.find((m) => m.mediaType === 'book')
    const podcast = rows.find((m) => m.mediaType === 'podcast')
    const { numBookAudioFiles, numPodcastEpisodes } = audioFileCounts(this.deps.sqlite)
    const numBook = numBookAudioFiles || 0
    return {
      books: { totalSize: book?.totalSize || 0, numItems: book?.numItems || 0, numAudioFiles: numBook },
      podcasts: { totalSize: podcast?.totalSize || 0, numItems: podcast?.numItems || 0, numAudioFiles: numPodcastEpisodes },
      total: {
        totalSize: (book?.totalSize || 0) + (podcast?.totalSize || 0),
        numItems: (book?.numItems || 0) + (podcast?.numItems || 0),
        numAudioFiles: numBook + numPodcastEpisodes
      }
    }
  }
}
