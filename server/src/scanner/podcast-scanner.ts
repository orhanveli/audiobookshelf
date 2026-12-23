// Legacy scanner/PodcastScanner.js: adds a podcast found on disk, and updates one that changed.
import { readdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { eq, inArray } from 'drizzle-orm'
import type { AudioFileObject, LibrarySettings } from '../db/json-types'
import { libraryItems, mediaProgresses, podcastEpisodes, podcasts, type LibraryItemRow, type PodcastEpisodeRow, type PodcastRow } from '../db/schema'
import { LogLevel } from '../lib/logger'
import { sanitize } from '../lib/sanitize'
import { getTitleIgnorePrefix } from '../lib/sorting'
import type { LibraryItemExpanded, PodcastExpanded } from '../services/library-items'
import { removeMediaItemsFromPlaylists } from '../services/playlist-core'
import { relinkAudioFile, updateAudioFileFromScan } from './book-scanner'
import type { ScanContext } from './context'
import { pickCoverImage, saveEmbeddedCoverArt, updateCoverFromImages } from './covers'
import { recurseFiles } from './file-utils'
import { debug, loadItem, sameValues, saveMetadataFile, scannedColumns, type RescanResult } from './item-updates'
import { isAt, type LibraryItemScanData } from './library-item-scan-data'
import { cutText } from './log-text'
import { scanPodcastMetadataFile } from './metadata-files'
import type { ScanLog } from './scan-log'
import type { EpisodeScanFields, PodcastScanMetadata } from './types'

/** What an episode's tags can set, in legacy's order. */
const TAG_KEYS = ['description', 'subtitle', 'publishedAt', 'pubDate', 'season', 'episode', 'title', 'episodeType'] as const

const toColumns = ({ publishedAt, ...fields }: EpisodeScanFields) => ({ ...fields, publishedAt: publishedAt === null ? null : new Date(publishedAt) })

const info = (log: ScanLog, text: string): void => log.addLog(LogLevel.INFO, cutText(text))

/**
 * The first path that leaves in doubt whether the audio files missing from the scan are gone, null when they are: a folder or file that
 * cannot be read, or a file that is there although the scan did not find it. An empty podcast folder counts as a share that is not
 * mounted. A file that scans ignore counts as gone.
 */
async function findUnreadPath(data: LibraryItemScanData): Promise<string | null> {
  const names = await readdir(data.path).catch(() => [])
  if (!names.length) return data.path

  // In a renamed folder, a replaced file (new path and inode) is both removed and found.
  const found = new Set(data.libraryFiles.map((file) => file.metadata.relPath))
  const files = data.audioLibraryFilesRemoved.map((file) => file.metadata.relPath).filter((file) => !found.has(file))
  const listing = await recurseFiles(data.path)
  const listed = new Set(listing.files.map((file) => file.path))
  // The scan leaves out everything below a folder it cannot list.
  const unread = listing.unread.map(({ path }) => path)
  const inDoubt = files.map((file) => (listed.has(file) ? file : unread.find((path) => !path || file === path || file.startsWith(path + '/')))).find((path) => path !== undefined)
  return inDoubt === undefined ? null : join(data.path, inDoubt)
}

export class PodcastScanner {
  constructor(private readonly sc: ScanContext) {}

  /**
   * Updates the podcast of `existing` and its episodes; the caller ran `data.checkLibraryItemData` on it and saves nothing, as for
   * `BookScanner.rescanExistingBookLibraryItem`. When files of episodes are missing but the folder could not be read completely, nothing
   * is changed, `existing` included: a share that is not mounted must not cost users their progress. The next scan looks again.
   */
  async rescanExistingPodcastLibraryItem(existing: LibraryItemRow, data: LibraryItemScanData, _librarySettings: LibrarySettings, log: ScanLog): Promise<RescanResult> {
    const { ctx } = this.sc
    const stored = await loadItem(this.sc, existing.id)
    const podcast = stored.media as PodcastExpanded
    const changes: Partial<PodcastRow> = {}
    const set = <Key extends keyof PodcastRow>(key: Key, value: PodcastRow[Key]) => {
      changes[key] = value
      ;(podcast as PodcastRow)[key] = value
    }

    const removed = podcast.podcastEpisodes.filter(({ audioFile }) => audioFile && data.checkAudioFileRemoved(audioFile))
    const unreadPath = removed.length ? await findUnreadPath(data) : null
    if (unreadPath) {
      log.addLog(LogLevel.WARN, `Podcast "${stored.relPath}" could not be read completely ("${unreadPath}") - nothing changed`)
      return { libraryItem: stored, wasUpdated: false, leftAlone: true }
    }
    const kept = podcast.podcastEpisodes.filter((episode) => !removed.includes(episode))
    const { updated, unmatched } = await this.updateEpisodes(kept, data, log)
    // The item's file list can lack a file that an episode has.
    const usedPaths = new Set(kept.map((episode) => episode.audioFile?.metadata.path))
    const newFiles = data.audioLibraryFilesAdded.filter((file) => !usedPaths.has(file.metadata.path))
    const added = [...unmatched, ...(await this.scan(data, newFiles))].map((audioFile) => this.newEpisode(audioFile, log))
    for (const { title } of added) info(log, `New Podcast episode "${title}" added`)

    const audioFiles = [...kept, ...added].map((episode) => episode.audioFile).filter((audioFile) => audioFile !== null)
    const numEpisodes = kept.length + added.length
    if (numEpisodes !== podcast.numEpisodes) set('numEpisodes', numEpisodes)
    const coverChanged = await updateCoverFromImages(this.sc, existing.id, 'podcast', podcast, data, (path) => set('coverPath', path), log)

    const { genres, tags, ...values } = await this.getPodcastMetadata(audioFiles[0], data, log, existing.id)
    const { title } = values
    for (const [key, value] of Object.entries(values) as Array<[keyof PodcastRow, never]>) {
      if (value === undefined || value === podcast[key]) continue
      debug(log, `Updating podcast ${key} "${podcast[key]}" => "${value}" for podcast "${title}"`)
      set(key, value)
    }
    for (const [key, list] of [['genres', genres], ['tags', tags]] as const) {
      const current = podcast[key] || []
      if (!list.length || sameValues(list, current)) continue
      debug(log, `Updating podcast ${key} "${current.join(',')}" => "${list.join(',')}" for podcast "${title}"`)
      set(key, list)
    }

    let savedCover: string | null = null
    let progressRemoved = 0
    const removedIds = removed.map((episode) => episode.id)
    try {
      if (!podcast.coverPath) {
        savedCover = await saveEmbeddedCoverArt(this.sc, audioFiles, existing.id, existing.path)
        if (savedCover) {
          debug(log, `Updating podcast "${title}" extracted embedded cover art from audio file to path "${savedCover}"`)
          set('coverPath', savedCover)
        }
      }
      const podcastChanged = Object.keys(changes).length > 0
      if (podcastChanged) await this.saveMetadataFile(existing, podcast, log)

      const updatedAt = new Date()
      ctx.db.transaction(
        (tx) => {
          if (removedIds.length) {
            progressRemoved = tx.delete(mediaProgresses).where(inArray(mediaProgresses.mediaItemId, removedIds)).returning({ id: mediaProgresses.id }).all().length
            tx.delete(podcastEpisodes).where(inArray(podcastEpisodes.id, removedIds)).run()
          }
          for (const { id, values } of updated) tx.update(podcastEpisodes).set({ ...values, updatedAt }).where(eq(podcastEpisodes.id, id)).run()
          for (const episode of added) tx.insert(podcastEpisodes).values({ ...toColumns(episode), id: crypto.randomUUID(), podcastId: podcast.id, createdAt: updatedAt, updatedAt }).run()
          if (podcastChanged) tx.update(podcasts).set({ ...changes, updatedAt }).where(eq(podcasts.id, podcast.id)).run()
          if (data.hasChanges || (podcastChanged && ctx.settings.serverSettings.storeMetadataWithItem)) tx.update(libraryItems).set({ ...scannedColumns(existing), updatedAt }).where(eq(libraryItems.id, existing.id)).run()
        },
        { behavior: 'immediate' }
      )
    } catch (error) {
      // The next scan extracts a cover only when there is none.
      if (savedCover) await rm(savedCover, { force: true }).catch(() => {})
      throw error
    }

    if (progressRemoved) log.addLog(LogLevel.INFO, `Removed ${progressRemoved} media progress for episodes`)
    for (const episode of removed) info(log, `Podcast episode "${episode.title}" audio file was removed`)
    // Has its own transactions and events. Entries left by an error here are not shown, and the start-up clean-up removes them.
    await removeMediaItemsFromPlaylists({ db: ctx.db, ports: ctx.ports() }, removedIds)
    return { libraryItem: await loadItem(this.sc, existing.id), wasUpdated: coverChanged || [Object.keys(changes), removed, updated, added].some((list) => list.length > 0) }
  }

  /** Null (logged) when the folder holds no usable audio file. When this rejects before the commit, nothing was added; after it, the item is saved. */
  async scanNewPodcastLibraryItem(data: LibraryItemScanData, _librarySettings: LibrarySettings, log: ScanLog): Promise<LibraryItemExpanded | null> {
    const { ctx } = this.sc
    const audioFiles = await this.scan(data, data.audioLibraryFiles)
    if (!audioFiles.length) {
      log.addLog(LogLevel.WARN, `Library item at path "${data.relPath}" has no audio files - ignoring`)
      return null
    }
    const episodes = audioFiles.map((audioFile) => this.newEpisode(audioFile, log))
    for (const { title } of episodes) info(log, `New Podcast episode "${title}" found`)

    const metadata = await this.getPodcastMetadata(audioFiles[0], data, log, null)
    const podcast = { ...metadata, explicit: !!metadata.explicit, podcastType: metadata.podcastType || 'episodic', coverPath: pickCoverImage(data) }
    const { title, titleIgnorePrefix } = podcast
    const id = crypto.randomUUID()
    const libraryItem = { ...data.libraryItemObject, id }

    let savedCover: string | null = null
    try {
      if (!podcast.coverPath) {
        savedCover = await saveEmbeddedCoverArt(this.sc, audioFiles, id, data.path)
        podcast.coverPath = savedCover
      }
      await this.saveMetadataFile(libraryItem, podcast, log)

      const podcastId = crypto.randomUUID()
      const now = new Date()
      const dates = { createdAt: now, updatedAt: now }
      ctx.db.transaction(
        (tx) => {
          tx.insert(podcasts)
            .values({ ...podcast, id: podcastId, autoDownloadEpisodes: false, autoDownloadSchedule: '0 * * * *', lastEpisodeCheck: new Date(0), maxEpisodesToKeep: 0, maxNewEpisodesToDownload: 3, numEpisodes: episodes.length, ...dates })
            .run()
          for (const episode of episodes) tx.insert(podcastEpisodes).values({ ...toColumns(episode), id: crypto.randomUUID(), podcastId, ...dates }).run()
          tx.insert(libraryItems).values({ ...libraryItem, mediaId: podcastId, isMissing: false, isInvalid: false, extraData: {}, title, titleIgnorePrefix, ...dates }).run()
        },
        { behavior: 'immediate' }
      )
    } catch (error) {
      if (savedCover) await rm(savedCover, { force: true }).catch(() => {})
      // The next scan takes another id.
      await rm(join(ctx.config.metadataPath, 'items', id), { recursive: true, force: true }).catch(() => {})
      throw error
    }

    ctx.filterData.addGenresToFilterData(data.libraryId, podcast.genres)
    ctx.filterData.addTagsToFilterData(data.libraryId, podcast.tags)
    return loadItem(this.sc, id)
  }

  private scan(data: LibraryItemScanData, files: LibraryItemScanData['libraryFiles']): Promise<AudioFileObject[]> {
    return this.sc.audioFiles.executeMediaFileScans('podcast', data, files)
  }

  /** Rescans changed audio files, and replaces old inodes. Episodes may share a file. `updated` holds the new values of their episodes, also set on `episodes`; `unmatched` the files that have none. */
  private async updateEpisodes(episodes: PodcastEpisodeRow[], data: LibraryItemScanData, log: ScanLog): Promise<{ updated: Array<{ id: string; values: Partial<PodcastEpisodeRow> }>; unmatched: AudioFileObject[] }> {
    const audioFiles = episodes.map((episode) => episode.audioFile).filter((audioFile) => audioFile !== null)
    const files = new Map(data.matchAudioFiles(audioFiles).map((file, i) => [audioFiles[i]!, file]))
    const modified = new Map(data.audioLibraryFilesModified.map((file) => [file.new.metadata.path, file.new]))
    const matchedPaths = new Set([...files.values()].map((file) => file?.metadata.path))
    const toScan = new Map([...modified].filter(([path]) => !matchedPaths.has(path)))
    const relinked = new Map<AudioFileObject, AudioFileObject>()
    for (const [audioFile, file] of files) {
      if (!file || (isAt(audioFile, file) && !modified.has(file.metadata.path))) continue
      const same = data.isAudioFileEdited(file) ? null : relinkAudioFile(audioFile, file)
      if (same) relinked.set(audioFile, same)
      else toScan.set(file.metadata.path, file)
    }

    const scanned = await this.scan(data, [...toScan.values()])
    const matched = new Set<AudioFileObject>()
    const updated: Array<{ id: string; values: Partial<PodcastEpisodeRow> }> = []
    for (const episode of episodes) {
      const { audioFile } = episode
      if (!audioFile) continue
      const same = relinked.get(audioFile)
      if (same) {
        if (same === audioFile) continue
        episode.audioFile = same
        updated.push({ id: episode.id, values: { audioFile: same } })
        continue
      }
      const path = files.get(audioFile)?.metadata.path
      const match = scanned.find((file) => file.metadata.path === path)
      if (!match) continue
      matched.add(match)

      const { title, subtitle, season, episode: number, episodeType, pubDate, description } = episode
      const before = { title, subtitle, season, episode: number, episodeType, pubDate, publishedAt: episode.publishedAt?.valueOf() ?? null, description }
      // As legacy, the episode keeps its chapters.
      const fields: EpisodeScanFields = { ...before, audioFile: updateAudioFileFromScan(audioFile, match), chapters: episode.chapters ?? [] }
      this.sc.audioFiles.setPodcastEpisodeMetadataFromAudioMetaTags(fields, log)
      const columns = toColumns(fields)
      const keys = ['audioFile' as const, ...TAG_KEYS.filter((key) => fields[key] !== before[key])]
      const values = Object.fromEntries(keys.map((key) => [key, columns[key]]))
      Object.assign(episode, values)
      updated.push({ id: episode.id, values })
      info(log, `Podcast episode "${episode.title}" keys changed [${keys.join(', ')}]`)
    }
    return { updated, unmatched: scanned.filter((audioFile) => !matched.has(audioFile)) }
  }

  private newEpisode(audioFile: AudioFileObject, log: ScanLog): EpisodeScanFields {
    const { filename, ext } = audioFile.metadata
    const episode: EpisodeScanFields = {
      title: audioFile.metaTags.tagTitle || filename.replace(ext, ''),
      subtitle: null,
      season: null,
      episode: null,
      episodeType: null,
      pubDate: null,
      publishedAt: null,
      description: null,
      audioFile: { ...audioFile, index: 1 }, // always 1
      chapters: audioFile.chapters || []
    }
    this.sc.audioFiles.setPodcastEpisodeMetadataFromAudioMetaTags(episode, log)
    return episode
  }

  /** Legacy `getPodcastMetadataFromScanData`: the folder name, then the first episode's tags, then metadata.json. `libraryItemId` is null for a new item. */
  private async getPodcastMetadata(firstAudioFile: AudioFileObject | undefined, data: LibraryItemScanData, log: ScanLog, libraryItemId: string | null): Promise<PodcastScanMetadata> {
    const { config, settings } = this.sc.ctx
    const metadata: PodcastScanMetadata = {
      title: data.mediaMetadata.title,
      titleIgnorePrefix: undefined,
      author: undefined,
      releaseDate: undefined,
      feedURL: undefined,
      imageURL: undefined,
      description: undefined,
      itunesPageURL: undefined,
      itunesId: undefined,
      itunesArtistId: undefined,
      language: undefined,
      podcastType: undefined,
      explicit: undefined,
      tags: [],
      genres: []
    }
    if (firstAudioFile) this.sc.audioFiles.setPodcastMetadataFromAudioMetaTags(firstAudioFile, metadata, log)
    await scanPodcastMetadataFile(log, data, metadata, libraryItemId, config.metadataPath)
    metadata.titleIgnorePrefix = getTitleIgnorePrefix(metadata.title, settings.serverSettings.sortingPrefixes)
    if (metadata.description) metadata.description = sanitize(metadata.description)
    return metadata
  }

  /** The keys abmetadata.ts reads. */
  private saveMetadataFile(item: Parameters<typeof saveMetadataFile>[1], podcast: Partial<PodcastRow>, log: ScanLog): Promise<void> {
    const json = {
      tags: podcast.tags || [],
      title: podcast.title,
      author: podcast.author ?? null,
      description: podcast.description ?? null,
      releaseDate: podcast.releaseDate ?? null,
      genres: podcast.genres || [],
      feedURL: podcast.feedURL ?? null,
      imageURL: podcast.imageURL ?? null,
      itunesPageURL: podcast.itunesPageURL ?? null,
      itunesId: podcast.itunesId ?? null,
      itunesArtistId: podcast.itunesArtistId ?? null,
      language: podcast.language ?? null,
      explicit: !!podcast.explicit,
      podcastType: podcast.podcastType
    }
    return saveMetadataFile(this.sc, item, json, log)
  }
}
