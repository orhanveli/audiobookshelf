import { and, eq, inArray } from 'drizzle-orm'
import { rm } from 'node:fs/promises'
import { basename, extname } from 'node:path'
import { checkCanAccessLibraryItem } from '../../auth/item-access'
import { libraryItems, mediaProgresses, podcastEpisodes, podcasts, type PodcastEpisodeRow, type UserRow } from '../../db/schema'
import type { BaseDeps } from '../../deps'
import type { ZipEntry } from '../../lib/http-types'
import { logger } from '../../lib/logger'
import { sanitize } from '../../lib/sanitize'
import { isPodcastMedia, type LibraryItemExpanded, type PodcastExpanded } from '../library-items'
import { removeMediaItemsFromPlaylists } from '../playlist-core'

type Json = Record<string, any>
type PodcastItem = LibraryItemExpanded & { media: PodcastExpanded }

/** A batch helper's refusal: legacy `sendErrorResult` answers `message` as text, or the bare status. */
export interface EpisodeBatchError {
  errorStatus: 400 | 403
  errorMessage?: string
}
/** Legacy's minimal mode: the item's `PODCAST_LIBRARY_ITEM_ATTRIBUTES` and the podcast's `PODCAST_ACCESS_ATTRIBUTES`. */
export interface MinimalPodcastItem {
  id: string
  libraryId: string | null
  mediaId: string | null
  mediaType: string | null
  path: string | null
  media: { id: string; explicit: boolean | null; tags: string[] | null }
}
export interface ResolvedEpisode<Item = PodcastItem> {
  libraryItem: Item
  episode: PodcastEpisodeRow
  entry: Json
}
type Resolved<Item> = EpisodeBatchError | { resolvedEpisodes: ResolvedEpisode<Item>[]; matchedLibraryItemCount: number }

/** The end of legacy `resolveRequestedPodcastEpisodes`: the requested episodes in request order; unknown items and episodes are skipped. */
function matchRequested<Item extends { id: string; media: { id: string } }>(requested: Json[], items: Item[], episodes: PodcastEpisodeRow[]): Resolved<Item> {
  const itemsById = new Map(items.map((li) => [li.id, li]))
  const episodesByKey = new Map(episodes.map((ep) => [`${ep.podcastId}:${ep.id}`, ep]))
  const resolvedEpisodes: ResolvedEpisode<Item>[] = []
  for (const entry of requested) {
    const libraryItem = itemsById.get(entry.libraryItemId)
    const episode = libraryItem && episodesByKey.get(`${libraryItem.media.id}:${entry.episodeId}`)
    if (libraryItem && episode) resolvedEpisodes.push({ libraryItem, episode, entry })
  }
  return { resolvedEpisodes, matchedLibraryItemCount: items.length }
}

const SUPPORTED_EPISODE_STRING_KEYS = ['title', 'subtitle', 'description', 'pubDate', 'episode', 'season', 'episodeType']

/** What `PATCH` and `batch/update` may set: legacy `buildEpisodeUpdatePayload`'s columns (`publishedAt` still the number sent). */
export type EpisodeUpdatePayload = Partial<Pick<PodcastEpisodeRow, 'title' | 'subtitle' | 'description' | 'pubDate' | 'episode' | 'season' | 'episodeType' | 'enclosureURL' | 'enclosureSize' | 'enclosureType' | 'chapters'>> & { publishedAt?: number }

/** Legacy `validateEpisodeBatchEntries`: a non-empty array of unique `{ libraryItemId, episodeId }` string pairs (with an object `payload` when required). */
export function validateEpisodeBatchEntries(entries: unknown, requirePayload = false): EpisodeBatchError | { libraryItemIds: string[]; episodeIds: string[] } {
  const invalid: EpisodeBatchError = { errorStatus: 400, errorMessage: 'Invalid payload' }
  if (!Array.isArray(entries) || !entries.length) return invalid
  const seenKeys = new Set<string>()
  const libraryItemIds = new Set<string>()
  const episodeIds = new Set<string>()
  for (const entry of entries) {
    const hasIds = entry && typeof entry.libraryItemId === 'string' && entry.libraryItemId && typeof entry.episodeId === 'string' && entry.episodeId
    const hasValidPayload = !requirePayload || (entry?.payload && typeof entry.payload === 'object')
    if (!hasIds || !hasValidPayload) return invalid
    const key = `${entry.libraryItemId}:${entry.episodeId}`
    if (seenKeys.has(key)) return invalid
    seenKeys.add(key)
    libraryItemIds.add(entry.libraryItemId)
    episodeIds.add(entry.episodeId)
  }
  return { libraryItemIds: [...libraryItemIds], episodeIds: [...episodeIds] }
}

/** Legacy `buildEpisodeUpdatePayload`: the supported keys of a request body, in body order, HTML sanitized. */
export function buildEpisodeUpdatePayload(body: unknown): EpisodeUpdatePayload {
  const updatePayload: Json = {}
  if (!body || typeof body !== 'object') return updatePayload
  const input = body as Json
  for (const key of Object.keys(input)) {
    if (SUPPORTED_EPISODE_STRING_KEYS.includes(key) && typeof input[key] === 'string') {
      let value = input[key]
      if ((key === 'description' || key === 'subtitle') && value) {
        const sanitized = sanitize(value)
        if (sanitized !== value) {
          logger.debug(`[PodcastController] Sanitized ${key} from "${value}" to "${sanitized}"`)
          value = sanitized
        }
      }
      updatePayload[key] = value
    } else if (key === 'enclosure') {
      const enclosure = input.enclosure
      if (enclosure === null) {
        updatePayload.enclosureURL = null
        updatePayload.enclosureSize = null
        updatePayload.enclosureType = null
      } else if (enclosure && typeof enclosure === 'object' && typeof enclosure.url === 'string') {
        const rawSize = enclosure.length
        const parsedSize = typeof rawSize === 'number' ? rawSize : typeof rawSize === 'string' && rawSize.trim() !== '' ? Number(rawSize) : null
        updatePayload.enclosureURL = enclosure.url
        updatePayload.enclosureType = typeof enclosure.type === 'string' ? enclosure.type : null
        updatePayload.enclosureSize = parsedSize !== null && Number.isFinite(parsedSize) && parsedSize >= 0 ? Math.trunc(parsedSize) : null
      }
    } else if (key === 'chapters' && Array.isArray(input[key]) && input[key].every((ch: any) => ch && typeof ch === 'object' && typeof ch.title === 'string' && ch.title && typeof ch.start === 'number' && Number.isFinite(ch.start))) {
      updatePayload[key] = input[key]
    } else if (key === 'publishedAt' && Number.isFinite(input[key])) {
      updatePayload[key] = input[key]
    }
  }
  return updatePayload
}

/** lodash `isEqual` compares numbers with SameValueZero, `Bun.deepEquals` with SameValue: `-0` becomes `0` before comparing (JSON values only). */
const withoutNegativeZero = (value: unknown): unknown => (Object.is(value, -0) ? 0 : Array.isArray(value) ? value.map(withoutNegativeZero) : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, withoutNegativeZero(inner)])) : value)

/**
 * Sequelize `episode.set(payload)`: the keys whose value changed, with the new values as the model holds them. A DATE is sanitized
 * to a `Date` (a falsy number stays as is) and compared by time (`DATE._isChanged`); anything else is compared like lodash `isEqual`.
 */
function changedValues(episode: PodcastEpisodeRow, payload: EpisodeUpdatePayload): Partial<PodcastEpisodeRow> {
  const changes: Json = {}
  for (const [key, raw] of Object.entries(payload)) {
    const original = (episode as Json)[key]
    if (key === 'publishedAt') {
      const value = raw ? new Date(raw as number) : raw
      const unchanged = original && value ? (value as Date).getTime() === original.getTime() : !original && !value && original === value
      // Stored like Sequelize writes it: a falsy number as its epoch date
      if (!unchanged) changes[key] = value instanceof Date ? value : new Date(value as number)
    } else if (!Bun.deepEquals(withoutNegativeZero(raw), withoutNegativeZero(original))) {
      changes[key] = raw
    }
  }
  return changes
}

/**
 * Legacy `buildEpisodeZipFileEntries`: one entry per episode with an audio file, named after the file (under the podcast folder's
 * name when the request spans several podcasts), a repeated name getting ` (2)`, ` (3)`, ...
 */
export function buildEpisodeZipFileEntries(resolvedEpisodes: ResolvedEpisode<{ path: string | null }>[], includePodcastFolder: boolean): ZipEntry[] {
  const usedZipNames = new Set<string>()
  const uniqueZipName = (desiredName: string) => {
    if (!usedZipNames.has(desiredName)) {
      usedZipNames.add(desiredName)
      return desiredName
    }
    const ext = extname(desiredName)
    const base = ext ? desiredName.slice(0, -ext.length) : desiredName
    let counter = 2
    while (usedZipNames.has(`${base} (${counter})${ext}`)) counter++
    const candidate = `${base} (${counter})${ext}`
    usedZipNames.add(candidate)
    return candidate
  }
  const entries: ZipEntry[] = []
  for (const { libraryItem, episode } of resolvedEpisodes) {
    const filePath = episode.audioFile?.metadata?.path
    if (!filePath) continue
    const name = episode.audioFile!.metadata.filename || basename(filePath)
    entries.push({ path: filePath, name: uniqueZipName(includePodcastFolder ? `${basename(libraryItem.path!)}/${name}` : name) })
  }
  return entries
}

/** Legacy `removeEpisodeAudioFiles` / the hard delete of `removeEpisode` (`fs.remove`): failures are logged, never thrown. */
async function removeEpisodeAudioFile(filePath: string): Promise<void> {
  await rm(filePath, { recursive: true, force: true })
    .then(() => logger.info(`[PodcastController] Hard deleted episode file at "${filePath}"`))
    .catch((error) => logger.error(`[PodcastController] Failed to hard delete episode file at "${filePath}"`, error))
}

/** Legacy `PodcastController` episode handlers: lookups, updates and deletes of podcast episodes (`ApiRouter.js:252-264`). */
export class PodcastEpisodeService {
  constructor(private readonly deps: Pick<BaseDeps, 'db' | 'libraryItems' | 'ports'>) {}

  /**
   * Legacy `resolveRequestedPodcastEpisodes` in `expanded` mode (`batch/update`, `batch/delete`): validate the entries, load their
   * expanded podcast items (403 when the user may not see one), then match the requested episodes; book items are skipped.
   */
  async resolve(requested: unknown, user: UserRow, requirePayload = false): Promise<Resolved<PodcastItem>> {
    const validated = validateEpisodeBatchEntries(requested, requirePayload)
    if ('errorStatus' in validated) return validated
    const items = (await this.deps.libraryItems.findAllExpandedWhere({ ids: validated.libraryItemIds })).filter((li) => li.mediaType === 'podcast')
    if (items.some((item) => !checkCanAccessLibraryItem(user, item))) return { errorStatus: 403 }
    const podcastItems = items.filter((li): li is PodcastItem => isPodcastMedia(li.media))
    return matchRequested(
      requested as Json[],
      podcastItems,
      podcastItems.flatMap((li) => li.media.podcastEpisodes)
    )
  }

  /** The same in legacy's minimal mode (`batch/get`, `batch/download`): the access columns of the items and only the requested episodes. */
  async resolveMinimal(requested: unknown, user: UserRow): Promise<Resolved<MinimalPodcastItem>> {
    const validated = validateEpisodeBatchEntries(requested)
    if ('errorStatus' in validated) return validated
    const { db } = this.deps
    const rows = await db
      .select({ id: libraryItems.id, libraryId: libraryItems.libraryId, mediaId: libraryItems.mediaId, mediaType: libraryItems.mediaType, path: libraryItems.path, podcastId: podcasts.id, explicit: podcasts.explicit, tags: podcasts.tags })
      .from(libraryItems)
      .innerJoin(podcasts, eq(podcasts.id, libraryItems.mediaId))
      .where(and(inArray(libraryItems.id, validated.libraryItemIds), eq(libraryItems.mediaType, 'podcast')))
    const items: MinimalPodcastItem[] = rows.map(({ podcastId, explicit, tags, ...item }) => ({ ...item, media: { id: podcastId, explicit, tags } }))
    if (items.some((item) => !checkCanAccessLibraryItem(user, item))) return { errorStatus: 403 }
    const podcastIds = items.map((li) => li.media.id)
    const episodes = podcastIds.length
      ? await db
          .select()
          .from(podcastEpisodes)
          .where(and(inArray(podcastEpisodes.id, validated.episodeIds), inArray(podcastEpisodes.podcastId, podcastIds)))
      : []
    return matchRequested(requested as Json[], items, episodes)
  }

  /** Legacy `updateEpisode`: sets the body's supported keys on the episode (in place), saves the changed ones and emits `item_updated`. */
  async updateEpisode(item: LibraryItemExpanded, episode: PodcastEpisodeRow, body: unknown): Promise<void> {
    const payload = buildEpisodeUpdatePayload(body)
    if (!Object.keys(payload).length) return
    const changes = changedValues(episode, payload)
    Object.assign(episode, changes)
    if (!Object.keys(changes).length) {
      logger.info(`[PodcastController] No changes to episode "${episode.title}"`)
      return
    }
    logger.info(`[PodcastController] Updated episode "${episode.title}" keys`, Object.keys(changes))
    episode.updatedAt = new Date()
    await this.deps.db
      .update(podcastEpisodes)
      .set({ ...changes, updatedAt: episode.updatedAt })
      .where(eq(podcastEpisodes.id, episode.id))
    this.deps.ports.realtime.libraryItemEmitter('item_updated', item)
  }

  /** Legacy `batchUpdateEpisodes` past its checks: every entry's changes in one transaction, then `item_updated` per podcast changed. */
  batchUpdate(resolved: ResolvedEpisode[]): number {
    const updatedItems = new Set<PodcastItem>()
    let episodesUpdated = 0
    this.deps.db.transaction(
      (tx) => {
        for (const { libraryItem, episode, entry } of resolved) {
          const payload = buildEpisodeUpdatePayload(entry.payload)
          if (!Object.keys(payload).length) continue
          const changes = changedValues(episode, payload)
          Object.assign(episode, changes)
          if (!Object.keys(changes).length) continue
          episode.updatedAt = new Date()
          tx.update(podcastEpisodes)
            .set({ ...changes, updatedAt: episode.updatedAt })
            .where(eq(podcastEpisodes.id, episode.id))
            .run()
          updatedItems.add(libraryItem)
          episodesUpdated++
        }
      },
      { behavior: 'immediate' }
    )
    for (const item of updatedItems) {
      logger.info(`[PodcastController] Batch updated episodes for podcast "${item.media.title}"`)
      this.deps.ports.realtime.libraryItemEmitter('item_updated', item)
    }
    return episodesUpdated
  }

  /**
   * Legacy `removeEpisode`, in its order: the file (hard), playlists, progress, the episode, the item's library file, `numEpisodes`,
   * then `item_updated`. Like legacy it reads the episode's audio file without a check: an episode without one throws (porting/podcasts.md).
   */
  async removeEpisode(item: PodcastItem, episode: PodcastEpisodeRow, hardDelete: boolean): Promise<void> {
    const { db } = this.deps
    item.media.podcastEpisodes = item.media.podcastEpisodes.filter((ep) => ep.id !== episode.id)
    if (hardDelete) await removeEpisodeAudioFile(episode.audioFile!.metadata.path)

    await removeMediaItemsFromPlaylists(this.deps, [episode.id])
    const progressRemoved = (await db.delete(mediaProgresses).where(eq(mediaProgresses.mediaItemId, episode.id)).returning({ id: mediaProgresses.id })).length
    if (progressRemoved) logger.info(`[PodcastController] Removed ${progressRemoved} media progress for episode ${episode.id}`)
    await db.delete(podcastEpisodes).where(eq(podcastEpisodes.id, episode.id))

    item.libraryFiles = item.libraryFiles!.filter((file) => file.ino !== episode.audioFile!.ino)
    item.updatedAt = new Date()
    await db.update(libraryItems).set({ libraryFiles: item.libraryFiles, updatedAt: item.updatedAt }).where(eq(libraryItems.id, item.id))
    const numEpisodes = item.media.podcastEpisodes.length
    // Sequelize saves only a changed attribute (and then `updatedAt`)
    if (item.media.numEpisodes !== numEpisodes) {
      Object.assign(item.media, { numEpisodes, updatedAt: new Date() })
      await db.update(podcasts).set({ numEpisodes, updatedAt: item.media.updatedAt }).where(eq(podcasts.id, item.media.id))
    }
    // Legacy clears `libraryItemsPodcastFilters` countCache here (`models/PodcastEpisode.js:144-146` afterDestroy); nothing ports it
    // yet. Whoever ports the cache must clear it here.
    this.deps.ports.realtime.libraryItemEmitter('item_updated', item)
  }

  /**
   * Legacy `batchDeleteEpisodes` past its checks: playlists first, then progress, episodes, each item's library files and
   * `numEpisodes` in one transaction, the files (hard), and `item_updated` per podcast. Returns the number removed.
   */
  async batchDelete(resolved: ResolvedEpisode[], hardDelete: boolean): Promise<number> {
    const byItem = new Map<PodcastItem, PodcastEpisodeRow[]>()
    for (const { libraryItem, episode } of resolved) byItem.set(libraryItem, [...(byItem.get(libraryItem) ?? []), episode])
    const removedEpisodes = resolved.map((r) => r.episode)
    const removedIds = removedEpisodes.map((ep) => ep.id)

    await removeMediaItemsFromPlaylists(this.deps, removedIds)
    this.deps.db.transaction(
      (tx) => {
        const progressRemoved = tx.delete(mediaProgresses).where(inArray(mediaProgresses.mediaItemId, removedIds)).returning({ id: mediaProgresses.id }).all().length
        if (progressRemoved) logger.info(`[PodcastController] Removed ${progressRemoved} media progress entries for ${removedIds.length} episodes`)
        tx.delete(podcastEpisodes).where(inArray(podcastEpisodes.id, removedIds)).run()
        for (const [item, episodes] of byItem) {
          const removedIdSet = new Set(episodes.map((ep) => ep.id))
          const removedInoSet = new Set(episodes.map((ep) => ep.audioFile?.ino).filter(Boolean))
          item.media.podcastEpisodes = item.media.podcastEpisodes.filter((ep) => !removedIdSet.has(ep.id))
          item.libraryFiles = (item.libraryFiles || []).filter((file) => !removedInoSet.has(file.ino))
          item.updatedAt = new Date()
          tx.update(libraryItems).set({ libraryFiles: item.libraryFiles, updatedAt: item.updatedAt }).where(eq(libraryItems.id, item.id)).run()
          const numEpisodes = item.media.podcastEpisodes.length
          if (item.media.numEpisodes !== numEpisodes) {
            Object.assign(item.media, { numEpisodes, updatedAt: new Date() })
            tx.update(podcasts).set({ numEpisodes, updatedAt: item.media.updatedAt }).where(eq(podcasts.id, item.media.id)).run()
          }
        }
      },
      { behavior: 'immediate' }
    )

    if (hardDelete) {
      for (const episode of removedEpisodes) {
        const filePath = episode.audioFile?.metadata?.path
        if (filePath) await removeEpisodeAudioFile(filePath)
      }
    }
    // Legacy clears `libraryItemsPodcastFilters` countCache here (afterDestroy hook, and `PodcastController` batch delete); nothing
    // ports it yet. Whoever ports the cache must clear it here.
    for (const [item, episodes] of byItem) {
      logger.info(`[PodcastController] Batch deleted ${episodes.length} episode(s) from podcast "${item.media.title}"`)
      this.deps.ports.realtime.libraryItemEmitter('item_updated', item)
    }
    return removedIds.length
  }
}
