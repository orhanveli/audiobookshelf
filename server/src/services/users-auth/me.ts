import { and, count, desc, eq, gt } from 'drizzle-orm'
import type { Db } from '../../db'
import { podcastEpisodes, sessions, type UserRow } from '../../db/schema'
import { checkCanAccessLibraryItem } from '../../auth/item-access'
import { parseUserAgent } from '../../lib/ua-parser'
import { libraryItemToOldJSONMinified } from '../../serializers/library-item'
import { mediaProgressToOldJSON, type MediaProgressRow } from '../../serializers/media-progress'
import { podcastEpisodeToOldJSON } from '../../serializers/podcast'
import { isPodcastMedia, type LibraryItemService } from '../library-items'

/** Legacy `utils.toNumber`: `isNaN(val)` coerces like `Number(val)`, so query arrays and objects behave as in legacy. */
export const toNumber = (val: unknown, fallback = 0): number => (val === null || Number.isNaN(Number(val)) ? fallback : Number(val))

/** Legacy `User.getOldMediaProgress(libraryItemId, episodeId)`: the first progress row of the item (of that episode, when given). */
export function findOldMediaProgress(progress: MediaProgressRow[], libraryItemId: string, episodeId: string | null) {
  const found = progress.find((mp) => {
    if (episodeId && mp.mediaItemId !== episodeId) return false
    return mp.extraData?.libraryItemId === libraryItemId
  })
  return found ? mediaProgressToOldJSON(found) : null
}

/** Legacy `MeController` reads that need more than the request's user. */
export class MeService {
  constructor(private readonly deps: { db: Db; libraryItems: LibraryItemService }) {}

  /** Legacy `getSessions` (not for guests): the user's unexpired auth sessions, newest update first, one page. */
  async getSessions(userId: string, refreshToken: string | undefined, page: number, itemsPerPage: number) {
    const { db } = this.deps
    const where = and(eq(sessions.userId, userId), gt(sessions.expiresAt, new Date()))
    const [{ total }] = (await db.select({ total: count() }).from(sessions).where(where)) as [{ total: number }]
    const rows = await db
      .select()
      .from(sessions)
      .where(where)
      .orderBy(desc(sessions.updatedAt))
      .limit(itemsPerPage)
      .offset(itemsPerPage * page)
    return {
      total,
      numPages: Math.ceil(total / itemsPerPage),
      page,
      itemsPerPage,
      sessions: rows.map((session) => ({
        id: session.id,
        ipAddress: session.ipAddress,
        userAgent: session.userAgent,
        deviceInfo: parseUserAgent(session.userAgent),
        createdAt: session.createdAt?.valueOf() ?? null,
        updatedAt: session.updatedAt?.valueOf() ?? null,
        current: !!refreshToken && (session.refreshToken === refreshToken || session.lastRefreshToken === refreshToken)
      }))
    }
  }

  /** `PodcastEpisode.findByPk`: any episode, whichever podcast it belongs to. */
  async findEpisode(episodeId: string | undefined) {
    if (!episodeId) return null
    return (await this.deps.db.select().from(podcastEpisodes).where(eq(podcastEpisodes.id, episodeId)).limit(1))[0] ?? null
  }

  /**
   * Legacy `getAllLibraryItemsInProgress`: items (or podcast episodes) with progress that is not finished and has started, that the
   * user can access, newest progress first.
   */
  async getItemsInProgress(user: UserRow, progress: MediaProgressRow[], limit: number) {
    const inProgress = progress.filter((mp) => !mp.isFinished && (mp.currentTime! > 0 || mp.ebookProgress! > 0))
    const ids = [...new Set(inProgress.map((mp) => mp.extraData?.libraryItemId).filter((id): id is string => !!id))]
    const items = await this.deps.libraryItems.findAllExpandedWhere({ ids })

    const itemsInProgress: Array<Record<string, unknown> & { progressLastUpdate: number }> = []
    for (const mediaProgress of inProgress) {
      const old = mediaProgressToOldJSON(mediaProgress)
      const item = items.find((li) => li.id === old.libraryItemId)
      if (!item || !checkCanAccessLibraryItem(user, item)) continue
      if (old.episodeId && isPodcastMedia(item.media)) {
        const episode = item.media.podcastEpisodes.find((ep) => ep.id === old.episodeId)
        if (episode) itemsInProgress.push({ ...libraryItemToOldJSONMinified(item), recentEpisode: podcastEpisodeToOldJSON(episode, item.id), progressLastUpdate: old.lastUpdate })
      } else if (!old.episodeId) {
        itemsInProgress.push({ ...libraryItemToOldJSONMinified(item), progressLastUpdate: old.lastUpdate })
      }
    }
    // fast-sort `desc` is a stable Array sort.
    return itemsInProgress.sort((a, b) => b.progressLastUpdate - a.progressLastUpdate).slice(0, limit)
  }
}
