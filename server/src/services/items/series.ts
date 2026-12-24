import { and, asc, eq, inArray, sql } from 'drizzle-orm'
import { usersOfLibrary } from '../../auth/library-access'
import type { Db } from '../../db'
import { mediaProgresses, series as seriesTable, type SeriesRow, type UserRow } from '../../db/schema'
import type { Plan3Ports } from '../../ports'
import { feedToOldJSONMinified } from '../../serializers/feed'
import { seriesToOldJSON } from '../../serializers/series'
import type { FeedCore } from '../feed-core'
import type { FilteredLibraryItem } from '../queries/library-items-book-filters'

export interface SeriesDeps {
  db: Db
  feeds: Pick<FeedCore, 'findFeedForUser'>
  ports: Pick<Plan3Ports, 'realtime'>
}

/** How `PATCH /series/:id` answers: JSON, or `res.status(400).send(text)` (text/html). */
export type SeriesResult = { kind: 'json'; body: unknown } | { kind: 'html'; status: 400; message: string }

/** Legacy `SeriesController` (`controllers/SeriesController.js`). */
export class SeriesService {
  constructor(private readonly deps: SeriesDeps) {}

  /**
   * `GET /series/:id` (`findOne`, deprecated in legacy): `include` is trimmed and empty entries dropped; `progress` uses the
   * middleware's accessible books, `rssfeed` the series' feed.
   */
  async findOne(user: UserRow, series: SeriesRow, libraryItemsInSeries: FilteredLibraryItem[], include: string[]): Promise<unknown> {
    const seriesJson: Record<string, unknown> = seriesToOldJSON(series)
    if (include.includes('progress')) {
      const mediaIds = libraryItemsInSeries.map((li) => li.media.id)
      // `user.getMediaProgress(mediaItemId)`: the first matching row in the order `authMiddleware` loads them
      const rows = await this.deps.db
        .select({ mediaItemId: mediaProgresses.mediaItemId, isFinished: mediaProgresses.isFinished })
        .from(mediaProgresses)
        .where(and(eq(mediaProgresses.userId, user.id), inArray(mediaProgresses.mediaItemId, mediaIds)))
        .orderBy(asc(mediaProgresses.mediaItemId), asc(mediaProgresses.isFinished), asc(mediaProgresses.currentTime), sql`rowid`)
      const finished = libraryItemsInSeries.filter((li) => rows.find((mp) => mp.mediaItemId === li.media.id)?.isFinished)
      seriesJson.progress = {
        libraryItemIds: libraryItemsInSeries.map((li) => li.id),
        libraryItemIdsFinished: finished.map((li) => li.id),
        isFinished: finished.length === libraryItemsInSeries.length
      }
    }
    if (include.includes('rssfeed')) {
      const feed = await this.deps.feeds.findFeedForUser(series.id, user)
      seriesJson.rssFeed = feed ? feedToOldJSONMinified(feed) : null
    }
    return seriesJson
  }

  /** `PATCH /series/:id` (`update`): string `name` and `description` only; no duplicate-name check (legacy TODO). */
  async update(series: SeriesRow, body: Record<string, unknown>): Promise<SeriesResult> {
    const payload: Partial<Pick<SeriesRow, 'name' | 'description'>> = {}
    for (const key of ['name', 'description'] as const) if (typeof body[key] === 'string') payload[key] = body[key] as string
    if (!Object.keys(payload).length) return { kind: 'html', status: 400, message: 'No valid fields to update' }

    // Sequelize `set` + `changed()`: written, with `updatedAt`, only when a value differs
    const changes = Object.fromEntries(Object.entries(payload).filter(([key, value]) => series[key as keyof typeof payload] !== value))
    if (Object.keys(changes).length) {
      const updatedAt = new Date()
      // A name already used in the library breaks the unique index and throws (legacy: the process exits; porting/items.md)
      await this.deps.db
        .update(seriesTable)
        .set({ ...changes, updatedAt })
        .where(eq(seriesTable.id, series.id))
      Object.assign(series, changes, { updatedAt })
      this.deps.ports.realtime.emitter('series_updated', seriesToOldJSON(series), usersOfLibrary(series.libraryId))
    }
    return { kind: 'json', body: seriesToOldJSON(series) }
  }
}
