import { and, asc, eq, inArray, sql } from 'drizzle-orm'
import { checkCanAccessLibraryItem } from '../../auth/item-access'
import type { Db } from '../../db'
import { libraryItems, playlistMediaItems, playlists, podcastEpisodes, type PlaylistRow, type UserRow } from '../../db/schema'
import { playlistToOldJSONExpanded } from '../../serializers/playlist'
import { getPlaylistExpanded, type PlaylistExpanded } from '../playlist-core'
import { libraryIdWhere } from './collections'

export type PlaylistEntry = { mediaItemId: string; mediaItemType: 'book' | 'podcastEpisode' }
export type PlaylistJsonExpanded = ReturnType<typeof playlistToOldJSONExpanded>

const rowid = (table: object) => sql<number>`${table}.rowid`

/**
 * Legacy `toOldJSONExpanded` for the user who asked: entries whose library item the user may not access are left out. Legacy shows
 * every entry (create accepts any item of the library, and any episode id), so an item the user cannot open was readable here (porting/collections-feeds.md).
 */
export function playlistJsonForUser(playlist: PlaylistExpanded, user: UserRow): PlaylistJsonExpanded {
  return playlistToOldJSONExpanded({ ...playlist, playlistMediaItems: playlist.playlistMediaItems.filter((entry) => checkCanAccessLibraryItem(user, entry.libraryItem)) })
}

/** Legacy `models/Playlist.js` and the playlist writes of `PlaylistController`: queries only, the route does the HTTP. */
export class PlaylistService {
  private readonly db: Db

  constructor({ db }: { db: Db }) {
    this.db = db
  }

  async findById(id: string): Promise<PlaylistRow | null> {
    return (await this.db.select().from(playlists).where(eq(playlists.id, id)).limit(1))[0] ?? null
  }

  /** Legacy `getMediaItemsExpandedWithLibraryItem` (S7's `getPlaylistExpanded`). */
  getExpanded(playlist: PlaylistRow): Promise<PlaylistExpanded> {
    return getPlaylistExpanded({ db: this.db }, playlist)
  }

  /**
   * Legacy `Playlist.getOldPlaylistsForUserAndLibrary` (`models/Playlist.js:37`) for `user`'s playlists (of `libraryId` if given), filtered
   * for the user like `playlistJsonForUser`. Legacy's query orders the joined rows by `playlistMediaItems.order` (a playlist without
   * entries first: NULL sorts first), then sorts by name with `localeCompare` (stable).
   */
  async getOldPlaylistsForUserAndLibrary(user: UserRow, libraryId?: string): Promise<PlaylistJsonExpanded[]> {
    const rows = await this.db
      .select({ playlist: playlists })
      .from(playlists)
      .leftJoin(playlistMediaItems, eq(playlistMediaItems.playlistId, playlists.id))
      .where(and(eq(playlists.userId, user.id), libraryId === undefined ? undefined : eq(playlists.libraryId, libraryId)))
      .orderBy(asc(playlistMediaItems.order))
    const byId = new Map<string, PlaylistRow>()
    for (const { playlist } of rows) if (!byId.has(playlist.id)) byId.set(playlist.id, playlist)
    const sorted = [...byId.values()].sort((a, b) => a.name!.localeCompare(b.name!))
    const result: PlaylistJsonExpanded[] = []
    for (const playlist of sorted) result.push(playlistJsonForUser(await this.getExpanded(playlist), user))
    return result
  }

  /** Library items (id, mediaId) among `ids`, optionally of one library and media type, in rowid order (legacy has no ORDER BY). */
  findItems(ids: string[], where: { libraryId?: string | unknown[]; mediaType?: string } = {}): Promise<Array<{ id: string; mediaId: string | null }>> {
    if (!ids.length) return Promise.resolve([])
    return this.db
      .select({ id: libraryItems.id, mediaId: libraryItems.mediaId })
      .from(libraryItems)
      .where(and(inArray(libraryItems.id, ids), where.libraryId === undefined ? undefined : libraryIdWhere(where.libraryId), where.mediaType === undefined ? undefined : eq(libraryItems.mediaType, where.mediaType)))
      .orderBy(asc(rowid(libraryItems)))
  }

  /** How many of the (possibly repeated) episode ids exist: legacy compares the rows found with the ids sent. */
  async countEpisodes(ids: string[]): Promise<number> {
    if (!ids.length) return 0
    return (await this.db.select({ id: podcastEpisodes.id }).from(podcastEpisodes).where(inArray(podcastEpisodes.id, ids))).length
  }

  /** The playlist's entry rows by `order` (legacy `getPlaylistMediaItems({ order: [['order', 'ASC']] })`). */
  getEntries(playlistId: string) {
    return this.db.select().from(playlistMediaItems).where(eq(playlistMediaItems.playlistId, playlistId)).orderBy(asc(playlistMediaItems.order), asc(rowid(playlistMediaItems)))
  }

  /** Legacy `create`'s transaction: the playlist, then one entry per item in the given order. */
  create(input: { libraryId: string; userId: string; name: string; description: string | null; entries: PlaylistEntry[] }): PlaylistRow {
    const now = new Date()
    const playlist: PlaylistRow = { id: crypto.randomUUID(), name: input.name, description: input.description, createdAt: now, updatedAt: now, libraryId: input.libraryId, userId: input.userId }
    this.db.transaction(
      (tx) => {
        tx.insert(playlists).values(playlist).run()
        if (input.entries.length) {
          const linkedAt = new Date()
          tx.insert(playlistMediaItems).values(input.entries.map((entry, index) => ({ id: crypto.randomUUID(), playlistId: playlist.id, ...entry, order: index + 1, createdAt: linkedAt }))).run()
        }
      },
      { behavior: 'immediate' }
    )
    return playlist
  }

  /** Legacy `playlist.set(payload); save()`: the changed fields plus a new `updatedAt`; returns the row as legacy's instance holds it. */
  async update(playlist: PlaylistRow, payload: Partial<Pick<PlaylistRow, 'name' | 'description'>>): Promise<PlaylistRow> {
    const updated = { ...playlist, ...payload, updatedAt: new Date() }
    await this.db.update(playlists).set({ ...payload, updatedAt: updated.updatedAt }).where(eq(playlists.id, playlist.id))
    return updated
  }

  /** Legacy `playlistMediaItemModel.create` / `bulkCreate`. */
  addEntries(playlistId: string, entries: Array<PlaylistEntry & { order: number }>): void {
    const now = new Date()
    this.db.insert(playlistMediaItems).values(entries.map((entry) => ({ id: crypto.randomUUID(), playlistId, ...entry, createdAt: now }))).run()
  }

  /** Removes the listed entries and writes the new orders, in one transaction (legacy destroys and updates them one by one). */
  writeEntries(orders: Array<{ id: string; order: number }>, removeIds: string[] = []): void {
    this.db.transaction(
      (tx) => {
        if (removeIds.length) tx.delete(playlistMediaItems).where(inArray(playlistMediaItems.id, removeIds)).run()
        for (const { id, order } of orders) tx.update(playlistMediaItems).set({ order }).where(eq(playlistMediaItems.id, id)).run()
      },
      { behavior: 'immediate' }
    )
  }

  /** Legacy `playlist.destroy()`: its entries go with it (ON DELETE CASCADE). */
  async delete(playlistId: string): Promise<void> {
    await this.db.delete(playlists).where(eq(playlists.id, playlistId))
  }
}
