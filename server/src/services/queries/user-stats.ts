import { access } from 'node:fs/promises'
import { and, eq, gte, lt, sql } from 'drizzle-orm'
import type { Db } from '../../db'
import { books, libraryItems, mediaProgresses, playbackSessions } from '../../db/schema'

/** `fsExtra.pathExists`. */
const pathExists = (p: string) => access(p).then(
  () => true,
  () => false
)

/**
 * Legacy passes `'<year>-01-01'` to Sequelize, which reads it with moment as local midnight and compares the column with
 * that instant formatted in UTC (`YYYY-MM-DD HH:mm:ss.SSS +00:00`). `Date` does the same from the parts.
 */
const yearStart = (year: number) => new Date(year, 0, 1)

const sum = (map: Record<string, number>, key: string, value: number) => {
  map[key] = (map[key] || 0) + value
}

/** Legacy `utils/queries/userStats.js`. */
export class UserStatsQueries {
  constructor(private readonly deps: { db: Db }) {}

  /** Legacy `getUserListeningSessionsForYear`: the sessions with their book (`required: false`) and its item, in random order. */
  private listeningSessionsForYear(userId: string, year: number) {
    return this.deps.db
      .select({
        session: playbackSessions,
        book: { id: books.id, coverPath: books.coverPath },
        libraryItemId: libraryItems.id
      })
      .from(playbackSessions)
      .leftJoin(books, eq(books.id, playbackSessions.mediaItemId))
      .leftJoin(libraryItems, and(eq(libraryItems.mediaId, books.id), eq(libraryItems.mediaType, 'book')))
      .where(and(eq(playbackSessions.userId, userId), gte(playbackSessions.createdAt, yearStart(year)), lt(playbackSessions.createdAt, yearStart(year + 1))))
      .orderBy(sql`RANDOM()`)
  }

  /** Legacy `getBookMediaProgressFinishedForYear`: book progress finished in the year, with its book (`required: true`), in random order. */
  private bookProgressesFinishedForYear(userId: string, year: number) {
    return this.deps.db
      .select({
        progress: mediaProgresses,
        book: { id: books.id, title: books.title, coverPath: books.coverPath },
        libraryItemId: libraryItems.id
      })
      .from(mediaProgresses)
      .innerJoin(books, eq(books.id, mediaProgresses.mediaItemId))
      .leftJoin(libraryItems, and(eq(libraryItems.mediaId, books.id), eq(libraryItems.mediaType, 'book')))
      .where(
        and(
          eq(mediaProgresses.userId, userId),
          eq(mediaProgresses.mediaItemType, 'book'),
          gte(mediaProgresses.finishedAt, yearStart(year)),
          lt(mediaProgresses.finishedAt, yearStart(year + 1))
        )
      )
      .orderBy(sql`RANDOM()`)
  }

  /** Legacy `getStatsForYear`. Months are the server's local months; the maps are plain objects so their key order is legacy's. */
  async getStatsForYear(userId: string, year: number) {
    const listeningSessions = await this.listeningSessionsForYear(userId, year)
    const bookProgressesFinished = await this.bookProgressesFinishedForYear(userId, year)

    let totalBookListeningTime = 0
    let totalPodcastListeningTime = 0
    let totalListeningTime = 0

    const authorListeningMap: Record<string, number> = {}
    const genreListeningMap: Record<string, number> = {}
    const narratorListeningMap: Record<string, number> = {}
    const monthListeningMap: Record<string, number> = {}
    const bookListeningMap: Record<string, number> = {}

    const booksWithCovers: string[] = []
    const finishedBooksWithCovers: string[] = []

    const numBooksFinished = bookProgressesFinished.length
    let longestAudiobookFinished: { id: string; title: string | null; duration: number; finishedAt: Date | null } | null = null
    for (const { progress, book, libraryItemId } of bookProgressesFinished) {
      // The first 5 that have a cover. A book without an item is skipped: legacy dereferences its missing item and the process exits (porting/users-auth.md).
      if (book.coverPath && libraryItemId && !finishedBooksWithCovers.includes(libraryItemId) && finishedBooksWithCovers.length < 5 && (await pathExists(book.coverPath))) {
        finishedBooksWithCovers.push(libraryItemId)
      }
      if (progress.duration && (!longestAudiobookFinished?.duration || progress.duration > longestAudiobookFinished.duration)) {
        longestAudiobookFinished = { id: book.id, title: book.title, duration: Math.round(progress.duration), finishedAt: progress.finishedAt }
      }
    }

    for (const { session: ls, book, libraryItemId } of listeningSessions) {
      // `mediaItem` is the book only for a book session (the afterFind hook); the first 25 with a cover.
      const mediaItem = ls.mediaItemType === 'book' ? book : null
      if (mediaItem?.coverPath && libraryItemId && !booksWithCovers.includes(libraryItemId) && !finishedBooksWithCovers.includes(libraryItemId) && booksWithCovers.length < 25 && (await pathExists(mediaItem.coverPath))) {
        booksWithCovers.push(libraryItemId)
      }

      const time = ls.timeListening || 0
      sum(monthListeningMap, String(ls.createdAt.getMonth()), time)

      totalListeningTime += time
      if (ls.mediaItemType === 'book') {
        totalBookListeningTime += time
        // A title whose running total is 0 restarts at this session's time, as in legacy.
        if (ls.displayTitle && !bookListeningMap[ls.displayTitle]) bookListeningMap[ls.displayTitle] = time
        else if (ls.displayTitle) bookListeningMap[ls.displayTitle] = bookListeningMap[ls.displayTitle]! + time

        const metadata = (ls.mediaMetadata ?? {}) as { authors?: Array<{ name: string }>; narrators?: string[]; genres?: string[] }
        for (const au of metadata.authors || []) sum(authorListeningMap, au.name, time)
        for (const narrator of metadata.narrators || []) sum(narratorListeningMap, narrator, time)
        // Legacy filters out "audiobook" and "audio book" genres.
        const genres = (metadata.genres || []).filter((g) => g && !g.toLowerCase().includes('audiobook') && !g.toLowerCase().includes('audio book'))
        for (const genre of genres) sum(genreListeningMap, genre, time)
      } else {
        totalPodcastListeningTime += time
      }
    }

    const topAuthors = Object.keys(authorListeningMap)
      .map((name) => ({ name, time: Math.round(authorListeningMap[name]!) }))
      .sort((a, b) => b.time - a.time)
      .slice(0, 3)

    let mostListenedNarrator: { time: number; name: string } | null = null
    for (const narrator in narratorListeningMap) {
      if (!mostListenedNarrator?.time || narratorListeningMap[narrator]! > mostListenedNarrator.time) mostListenedNarrator = { time: Math.round(narratorListeningMap[narrator]!), name: narrator }
    }

    const topGenres = Object.keys(genreListeningMap)
      .map((genre) => ({ genre, time: Math.round(genreListeningMap[genre]!) }))
      .sort((a, b) => b.time - a.time)
      .slice(0, 3)

    let mostListenedMonth: { month: number; time: number } | null = null
    for (const month in monthListeningMap) {
      if (!mostListenedMonth?.time || monthListeningMap[month]! > mostListenedMonth.time) mostListenedMonth = { month: Number(month), time: Math.round(monthListeningMap[month]!) }
    }

    return {
      totalListeningSessions: listeningSessions.length,
      totalListeningTime: Math.round(totalListeningTime),
      totalBookListeningTime: Math.round(totalBookListeningTime),
      totalPodcastListeningTime: Math.round(totalPodcastListeningTime),
      topAuthors,
      topGenres,
      mostListenedNarrator,
      mostListenedMonth,
      numBooksFinished,
      numBooksListened: Object.keys(bookListeningMap).length,
      longestAudiobookFinished,
      booksWithCovers,
      finishedBooksWithCovers
    }
  }
}

