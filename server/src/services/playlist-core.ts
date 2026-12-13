import { asc, eq, inArray, sql } from 'drizzle-orm'
import { checkCanAccessLibraryItem } from '../auth/item-access'
import type { Db } from '../db'
import { libraryItems, playlistMediaItems, playlists, podcastEpisodes, podcasts, users, type PlaylistMediaItemRow, type PlaylistRow, type PodcastEpisodeRow, type UserRow } from '../db/schema'
import { logger } from '../lib/logger'
import type { Plan3Ports } from '../ports'
import { playlistToOldJSONExpanded } from '../serializers/playlist'
import { loadMedia, type LibraryItemExpanded } from './library-items'

/** What the playlist helpers need: `AppDeps` fits. */
export interface PlaylistDeps {
  db: Db
  ports: Pick<Plan3Ports, 'realtime'>
}

/** Legacy `Playlist` with `getMediaItemsExpandedWithLibraryItem()` loaded as `playlistMediaItems`. */
export type PlaylistExpanded = PlaylistRow & {
  playlistMediaItems: Array<PlaylistMediaItemRow & ({ mediaItemType: 'book'; libraryItem: LibraryItemExpanded } | { mediaItemType: 'podcastEpisode'; episode: PodcastEpisodeRow; libraryItem: LibraryItemExpanded })>
}

const rowid = (table: object) => sql<number>`${table}.rowid`

/**
 * Legacy `toOldJSONExpanded` for `user`: entries whose library item the user may not access are left out. Legacy shows every entry
 * (playlist writes accept any item of the library, and any episode id), so an item the user cannot open was readable (P2-R34,
 * porting/collections-feeds.md).
 */
export function playlistJsonForUser(playlist: PlaylistExpanded, user: UserRow): ReturnType<typeof playlistToOldJSONExpanded> {
  return playlistToOldJSONExpanded({ ...playlist, playlistMediaItems: playlist.playlistMediaItems.filter((entry) => checkCanAccessLibraryItem(user, entry.libraryItem)) })
}

/**
 * Legacy `Playlist.getMediaItemsExpandedWithLibraryItem` (`Playlist.js:272`): the entries by `order`, a book with its library item
 * (authors, series), an episode with its podcast's library item (legacy loads the podcast without its episodes, so the item's
 * `numEpisodes` and `size` are 0). An entry whose book or episode is gone is left out (legacy would throw on it).
 */
export async function getPlaylistExpanded({ db }: Pick<PlaylistDeps, 'db'>, playlist: PlaylistRow): Promise<PlaylistExpanded> {
  const entries = await db.select().from(playlistMediaItems).where(eq(playlistMediaItems.playlistId, playlist.id)).orderBy(asc(playlistMediaItems.order), asc(rowid(playlistMediaItems)))
  const bookIds = entries.filter((e) => e.mediaItemType === 'book').map((e) => e.mediaItemId!)
  const episodeIds = entries.filter((e) => e.mediaItemType === 'podcastEpisode').map((e) => e.mediaItemId!)

  const bookItems = bookIds.length ? await db.select().from(libraryItems).where(inArray(libraryItems.mediaId, bookIds)) : []
  const bookMedia = await loadMedia(db, bookItems)
  const itemByBookId = new Map<string, LibraryItemExpanded>()
  for (const item of bookItems) {
    const loaded = bookMedia.get(item.id)
    if (loaded) itemByBookId.set(item.mediaId!, { ...item, media: loaded.media })
  }

  const episodes = episodeIds.length ? await db.select().from(podcastEpisodes).where(inArray(podcastEpisodes.id, episodeIds)) : []
  const podcastIds = [...new Set(episodes.map((e) => e.podcastId!))]
  const podcastRows = podcastIds.length ? await db.select().from(podcasts).where(inArray(podcasts.id, podcastIds)) : []
  const podcastItems = podcastIds.length ? await db.select().from(libraryItems).where(inArray(libraryItems.mediaId, podcastIds)) : []
  const episodeById = new Map(episodes.map((e) => [e.id, e]))
  const podcastById = new Map(podcastRows.map((p) => [p.id, p]))
  const itemByPodcastId = new Map(podcastItems.map((i) => [i.mediaId!, i]))

  const playlistEntries: PlaylistExpanded['playlistMediaItems'] = []
  for (const entry of entries) {
    if (entry.mediaItemType === 'book') {
      const libraryItem = itemByBookId.get(entry.mediaItemId!)
      if (libraryItem) playlistEntries.push({ ...entry, mediaItemType: 'book', libraryItem })
    } else if (entry.mediaItemType === 'podcastEpisode') {
      const episode = episodeById.get(entry.mediaItemId!)
      const podcast = episode && podcastById.get(episode.podcastId!)
      const item = episode && itemByPodcastId.get(episode.podcastId!)
      if (episode && podcast && item) playlistEntries.push({ ...entry, mediaItemType: 'podcastEpisode', episode, libraryItem: { ...item, media: { ...podcast, podcastEpisodes: [] } } })
    }
  }
  return { ...playlist, playlistMediaItems: playlistEntries }
}

/**
 * Legacy `Playlist.removeMediaItemsFromPlaylists` (`Playlist.js:172`): takes the media items (book or episode ids) out of every
 * playlist that holds them and re-numbers the rest. A playlist left empty is deleted. Each owner gets `playlist_updated`, or
 * `playlist_removed` for a deleted playlist, with the expanded JSON of what is left (read before the playlist is deleted), filtered for
 * the owner like `playlistJsonForUser` (P2-R34).
 */
export async function removeMediaItemsFromPlaylists({ db, ports }: PlaylistDeps, mediaItemIds: string[]): Promise<void> {
  if (!mediaItemIds?.length) return
  const playlistIds = [...new Set((await db.select({ playlistId: playlistMediaItems.playlistId }).from(playlistMediaItems).where(inArray(playlistMediaItems.mediaItemId, mediaItemIds)).orderBy(asc(rowid(playlistMediaItems)))).map((r) => r.playlistId!))]

  for (const playlistId of playlistIds) {
    const playlist = (await db.select().from(playlists).where(eq(playlists.id, playlistId)).limit(1))[0]
    if (!playlist) continue
    // Read and write in one transaction, so an entry added meanwhile is neither missed nor left with a duplicate `order`.
    const remaining = db.transaction(
      (tx) => {
        const entries = tx.select().from(playlistMediaItems).where(eq(playlistMediaItems.playlistId, playlistId)).orderBy(asc(playlistMediaItems.order), asc(rowid(playlistMediaItems))).all()
        let kept = 0
        for (const entry of entries) {
          if (mediaItemIds.includes(entry.mediaItemId!)) {
            tx.delete(playlistMediaItems).where(eq(playlistMediaItems.id, entry.id)).run()
          } else {
            kept++
            if (entry.order !== kept) tx.update(playlistMediaItems).set({ order: kept }).where(eq(playlistMediaItems.id, entry.id)).run()
          }
        }
        return kept
      },
      { behavior: 'immediate' }
    )

    const expanded = await getPlaylistExpanded({ db }, playlist)
    if (!remaining) {
      logger.info(`[ApiRouter] Playlist "${playlist.name}" has no more items - removing it`)
      await db.delete(playlists).where(eq(playlists.id, playlistId))
    }
    // No owner row: nobody to send to (the userId FK cascades, so only a null userId gets here).
    const owner = playlist.userId ? (await db.select().from(users).where(eq(users.id, playlist.userId)).limit(1))[0] : undefined
    if (owner) ports.realtime.clientEmitter(owner.id, remaining ? 'playlist_updated' : 'playlist_removed', playlistJsonForUser(expanded, owner))
  }
}
