import { and, eq, type SQL } from 'drizzle-orm'
import type { Db } from '../../db'
import { devices, playbackSessions } from '../../db/schema'
import { playbackSessionFromRow, playbackSessionToJSON, type OpenPlaybackSession } from '../../serializers/playback-session'

const pad = (n: number) => String(n).padStart(2, '0')
/** `date-and-time`'s `format(new Date(), 'YYYY-MM-DD')`: the server's local date. */
const localDate = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`

/** What legacy's stats object holds per item; `lastUpdate` reads a property the session object does not have, so it is always undefined. */
interface ListeningItem {
  id: string | null
  timeListening: number | null
  mediaMetadata: unknown
  lastUpdate: undefined
}

export interface ListeningStats {
  totalTime: number
  items: Record<string, ListeningItem>
  days: Record<string, number>
  dayOfWeek: Record<string, number>
  today: number
  /** As legacy's `res.json` sends them: each session's `toJSON()`. */
  recentSessions: Array<ReturnType<typeof playbackSessionToJSON>>
}

/** Legacy `ApiRouter` listening helpers (`ApiRouter.js:530-583`) over `Database.getPlaybackSessions` (sessions with their device). */
export class ListeningService {
  constructor(private readonly deps: { db: Db }) {}

  /** Legacy `PlaybackSession.getOldPlaybackSessions(where)`: no ORDER BY, so table order. */
  private async sessionsWhere(where: SQL | undefined): Promise<OpenPlaybackSession[]> {
    const rows = await this.deps.db.select().from(playbackSessions).leftJoin(devices, eq(playbackSessions.deviceId, devices.id)).where(where)
    return rows.map((r) => playbackSessionFromRow({ ...r.playbackSessions, device: r.devices }))
  }

  /** Legacy `getUserListeningSessionsHelper`: newest update first (a stable sort, ties in table order). */
  async getUserListeningSessions(userId: string): Promise<OpenPlaybackSession[]> {
    return (await this.sessionsWhere(eq(playbackSessions.userId, userId))).sort((a, b) => b.updatedAt - a.updatedAt)
  }

  /** Legacy `getUserItemListeningSessionsHelper`. */
  async getUserItemListeningSessions(userId: string, mediaItemId: string): Promise<OpenPlaybackSession[]> {
    return (await this.sessionsWhere(and(eq(playbackSessions.userId, userId), eq(playbackSessions.mediaItemId, mediaItemId)))).sort((a, b) => b.updatedAt - a.updatedAt)
  }

  /**
   * Legacy `getUserListeningStatsHelpers`. A session without listening time holds null (`timeListening || null`), and legacy
   * adds it as is: `0 + null` is 0 and an item's first null stays null, so the sums below keep JavaScript's null arithmetic.
   */
  async getUserListeningStats(userId: string): Promise<ListeningStats> {
    const today = localDate(new Date())
    const listeningSessions = await this.getUserListeningSessions(userId)
    const stats: ListeningStats = { totalTime: 0, items: {}, days: {}, dayOfWeek: {}, today: 0, recentSessions: listeningSessions.slice(0, 10).map(playbackSessionToJSON) }
    for (const s of listeningSessions) {
      let time = s.timeListening as unknown as number
      if (typeof time === 'string') time = Number(time)

      if (s.dayOfWeek) {
        stats.dayOfWeek[s.dayOfWeek] = (stats.dayOfWeek[s.dayOfWeek] || 0) + time
      }
      if (s.date && time > 0) {
        stats.days[s.date] = (stats.days[s.date] || 0) + time
        if (s.date === today) stats.today += time
      }
      // `items[null]` is legacy's `items["null"]`.
      const key = String(s.libraryItemId)
      const item = stats.items[key]
      if (!item) stats.items[key] = { id: s.libraryItemId, timeListening: time, mediaMetadata: s.mediaMetadata, lastUpdate: undefined }
      else (item.timeListening as number) += time

      stats.totalTime += time
    }
    return stats
  }
}
