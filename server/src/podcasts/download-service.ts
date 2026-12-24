import { eq, inArray } from 'drizzle-orm'
import { lstat, mkdir, rename, rm } from 'node:fs/promises'
import { checkCanAccessLibraryItem } from '../auth/item-access'
import type { BackgroundService } from '../background'
import type { AudioFileObject, LibraryFileObject } from '../db/json-types'
import { libraryItems, mediaProgresses, podcastEpisodes, podcasts, type LibraryFolderRow, type PodcastEpisodeRow } from '../db/schema'
import { pathExists } from '../lib/legacy-utils'
import { logger } from '../lib/logger'
import type { RssPodcastEpisode } from '../lib/podcast-feed'
import type { SafeFetchHooks } from '../lib/safe-fetch'
import { untilAborted } from '../lib/until-aborted'
import type { MediaProbeData } from '../media/media-probe-data'
import { probe } from '../media/prober'
import type { DownloadQueueDetails, EpisodeDownloadJSON, PodcastDownloadPort, TaskHandle } from '../ports'
import type { PortContext } from '../ports/context'
import { audioFileFromProbe, libraryFileFromPath } from '../scanner/file-objects'
import { libraryItemToOldJSONExpanded } from '../serializers/library-item'
import { podcastEpisodeToOldJSONExpanded } from '../serializers/podcast'
import type { LibraryItemExpanded } from '../services/library-items'
import { removeMediaItemsFromPlaylists } from '../services/playlist-core'
import type { AuthedUser } from '../services/tokens'
import type { PodcastItem } from '../services/podcasts/check-new'
import { downloadFile, downloadPodcastEpisode, type DownloadNet } from './download-episode'
import { PodcastEpisodeDownload } from './episode-download'
import { importPodcastsFromFeedUrls } from './opml-import'

// Inside the shutdown's limit (`SHUTDOWN_TIMEOUT_MS`): the partial file's removal, and all of `stop()`.
const REMOVE_ON_STOP_MS = 2000
const STOP_MS = 3000

/** Only ENOENT means free: a storage error does not. */
const isFree = (path: string): Promise<boolean> => lstat(path).then(() => false, (error) => error.code === 'ENOENT')

/** Legacy `fileUtils.removeFile` (fs-extra remove: no error for a missing path). */
async function removeFile(path: string): Promise<boolean> {
  try {
    await rm(path, { recursive: true, force: true })
    return true
  } catch (error) {
    logger.error(`[fileUtils] Failed remove file "${path}"`, error)
    return false
  }
}

const totalSize = (files: LibraryFileObject[]) => files.reduce((total, file) => total + (Number(file.metadata.size) || 0), 0)

/** Legacy `PodcastEpisode.createFromRssPodcastEpisode`, not saved yet. A field that the feed (or the request) leaves out stays undefined, as in legacy's events. */
function episodeFromRss(ep: RssPodcastEpisode, podcastId: string, audioFile: AudioFileObject, now: Date): PodcastEpisodeRow {
  const { season, episode, episodeType, title, subtitle, description, pubDate, publishedAt, enclosure, guid } = ep
  const date = new Date(publishedAt ?? Number.NaN)
  const chapters = audioFile.chapters?.length ? audioFile.chapters : ep.chapters?.length ? ep.chapters : []
  return {
    id: crypto.randomUUID(),
    index: null,
    season,
    episode,
    episodeType,
    title,
    subtitle,
    description,
    pubDate,
    enclosureURL: enclosure.url || null,
    enclosureSize: (enclosure.length || null) as number | null, // text, which the INTEGER column converts
    enclosureType: enclosure.type || null,
    publishedAt: Number.isNaN(date.valueOf()) ? null : date,
    audioFile,
    chapters: chapters.map((chapter) => ({ ...chapter })),
    extraData: guid ? { guid } : {},
    createdAt: now,
    updatedAt: now,
    podcastId
  }
}

/** By guid; by enclosure URL when one of them has no guid. */
function isSameEpisode(a: PodcastEpisodeRow, b: PodcastEpisodeRow): boolean {
  if (a.extraData?.guid && b.extraData?.guid) return a.extraData.guid === b.extraData.guid
  return !!a.enclosureURL && a.enclosureURL === b.enclosureURL
}

/**
 * Legacy `PodcastManager`'s download half: one episode download at a time, the rest queued. Legacy calls it without awaiting, so nothing
 * here rejects: an unexpected throw is logged and the queue goes on (`porting/podcasts.md`).
 */
export class PodcastDownloadService implements PodcastDownloadPort, BackgroundService {
  private queue: PodcastEpisodeDownload[] = []
  private current: PodcastEpisodeDownload | null = null
  /** The running download's chain, which `stop()` awaits. */
  private running: Promise<void> = Promise.resolve()
  private readonly abort = new AbortController()
  /** The running episode checks and OPML imports, which `stop()` awaits; none of them rejects. */
  private readonly background = new Set<Promise<void>>()
  /** Failed episode checks in a row, by library item id (legacy `failedCheckMap`). */
  private readonly failedChecks = new Map<string, number>()

  constructor(
    private readonly ctx: PortContext,
    private readonly opts: { fetchHooks?: SafeFetchHooks } = {}
  ) {}

  private get stopped(): boolean {
    return this.abort.signal.aborted
  }

  /** Legacy has no start-up work. */
  start(): Promise<void> {
    return Promise.resolve()
  }

  /**
   * Aborts the running download (fetch and ffmpeg) and removes its partial file, drops the queue, starts and emits nothing more but
   * the finished task of a running OPML import. Waits for the running download, episode checks and imports to end, but not for storage that hangs.
   */
  async stop(): Promise<void> {
    this.queue = []
    this.abort.abort()
    await Promise.race([Promise.all([this.running, ...this.background]), Bun.sleep(STOP_MS)])
    this.current = null
  }

  /** Lets `stop()` wait for `work`, whether it succeeds or fails. */
  private track(work: Promise<unknown>): void {
    const ended: Promise<void> = work.then(() => {}, () => {}).finally(() => this.background.delete(ended))
    this.background.add(ended)
  }

  /** Emits to the users who may access `item`; legacy sends these events to every user (`porting/podcasts.md`). */
  private emitForItem(item: LibraryItemExpanded, event: string, data: unknown): void {
    this.ctx.ports().realtime.emitter(event, data, (user) => checkCanAccessLibraryItem(user, item))
  }

  getDownloadQueueDetails(libraryId: string, user: AuthedUser): DownloadQueueDetails {
    const isShown = (d: PodcastEpisodeDownload) => d.libraryId === libraryId && checkCanAccessLibraryItem(user, d.libraryItem)
    return {
      currentDownload: this.current && isShown(this.current) ? this.current.toJSONForClient() : undefined,
      queue: this.queue.filter(isShown).map((d) => d.toJSONForClient())
    }
  }

  getEpisodeDownloadsInQueue(libraryItemId: string): EpisodeDownloadJSON[] {
    return this.queue.filter((d) => d.libraryItemId === libraryItemId).map((d) => d.toJSONForClient())
  }

  currentDownload(): EpisodeDownloadJSON | null {
    return this.current?.toJSONForClient() ?? null
  }

  clearDownloadQueue(libraryItemId?: string): void {
    if (!this.queue.length) return // legacy looks at the whole queue, not the item's part of it
    if (!libraryItemId) {
      logger.info(`[PodcastManager] Clearing all downloads in queue (${this.queue.length})`)
      this.queue = []
      return
    }
    const known = this.queue.find((d) => d.libraryItemId === libraryItemId)
    const kept = this.queue.filter((d) => d.libraryItemId !== libraryItemId)
    logger.info(`[PodcastManager] Clearing downloads in queue for item "${libraryItemId}" (${this.queue.length - kept.length})`)
    this.queue = kept

    const cleared = (item: LibraryItemExpanded | null) => {
      if (item && !this.stopped) this.emitForItem(item, 'episode_download_queue_cleared', libraryItemId)
    }
    if (known) cleared(known.libraryItem)
    else this.ctx.libraryItems.getExpandedById(libraryItemId).then(cleared).catch((error) => logger.error(`[PodcastManager] Failed to report the cleared download queue of item "${libraryItemId}"`, error))
  }

  /** Legacy `downloadPodcastEpisodes`: an episode that cannot be set up (bad or missing enclosure URL) ends the batch there. */
  downloadEpisodes(item: LibraryItemExpanded, episodes: unknown[], isAutoDownload = false): void {
    try {
      for (const ep of episodes) this.startDownload(PodcastEpisodeDownload.create(ep as RssPodcastEpisode, item, isAutoDownload, item.libraryId))
    } catch (error) {
      logger.error('[PodcastManager] Failed to queue podcast episode downloads', error)
    }
  }

  createPodcastsFromFeedUrls(urls: string[], folder: LibraryFolderRow, autoDownloadEpisodes: boolean): void {
    if (this.stopped) return
    this.track(importPodcastsFromFeedUrls(this.ctx, urls, folder, autoDownloadEpisodes, this.abort.signal).catch((error) => logger.error('[PodcastManager] OPML import failed', error)))
  }

  /** Legacy `runEpisodeCheck` (cron): false when auto download is off, which too many failed checks in a row (`MAX_FAILED_EPISODE_CHECKS`) cause. */
  runEpisodeCheck(libraryItem: LibraryItemExpanded): Promise<boolean> {
    const check = this.checkEpisodes(libraryItem as PodcastItem) // the cron passes podcasts only
    this.track(check)
    return check
  }

  private async checkEpisodes(item: PodcastItem): Promise<boolean> {
    const { id, media } = item
    if (this.stopped) return !!media.autoDownloadEpisodes
    const { checkNew } = this.ctx.deps().areas.podcasts
    const lastEpisodeCheck = media.lastEpisodeCheck?.valueOf() || 0
    const latestEpisodePublishedAt = Math.max(0, ...media.podcastEpisodes.map((ep) => ep.publishedAt?.valueOf() || 0))
    logger.info(
      `[PodcastManager] runEpisodeCheck: "${media.title}" | Last check: ${new Date(lastEpisodeCheck)} | ${latestEpisodePublishedAt ? `Latest episode pubDate: ${new Date(latestEpisodePublishedAt)}` : 'No latest episode'}`
    )

    // `lastEpisodeCheck` is the current time when a podcast is added
    const dateToCheckForEpisodesAfter = latestEpisodePublishedAt || lastEpisodeCheck
    logger.debug(`[PodcastManager] runEpisodeCheck: "${media.title}" checking for episodes after ${new Date(dateToCheckForEpisodesAfter)}`)
    const newEpisodes = await untilAborted(checkNew.checkPodcastForNewEpisodes(item, dateToCheckForEpisodesAfter, media.maxNewEpisodesToDownload as number), this.abort.signal)
    // Saving `lastEpisodeCheck` now would skip the new episodes for good: a stopped service downloads nothing
    if (this.stopped) return !!media.autoDownloadEpisodes
    logger.debug(`[PodcastManager] runEpisodeCheck: ${newEpisodes?.length || 'N/A'} episodes found`)

    let disable = false
    if (newEpisodes) {
      this.failedChecks.delete(id)
      if (newEpisodes.length) {
        logger.info(`[PodcastManager] Found ${newEpisodes.length} new episodes for podcast "${media.title}" - starting download`)
        this.downloadEpisodes(item, newEpisodes, true)
      } else {
        logger.debug(`[PodcastManager] No new episodes for "${media.title}"`)
      }
    } else {
      const { notifications } = this.ctx.ports()
      const { maxFailedEpisodeChecks } = this.ctx.config
      const failed = (this.failedChecks.get(id) ?? 0) + 1
      const message = `[PodcastManager] runEpisodeCheck ${failed} failed attempts at checking episodes for "${media.title}"`
      disable = maxFailedEpisodeChecks !== 0 && failed >= maxFailedEpisodeChecks
      // The feed URL and the title are passed on as they are, null too
      if (disable) {
        logger.error(`${message} - disabling auto download`)
        void notifications.onRSSFeedDisabled(media.feedURL!, failed, media.title!)
        this.failedChecks.delete(id)
      } else {
        logger.warn(message)
        void notifications.onRSSFeedFailed(media.feedURL!, failed, media.title!)
        this.failedChecks.set(id, failed)
      }
    }

    await checkNew.finishEpisodeCheck(item, disable ? { autoDownloadEpisodes: false } : {})
    return !!media.autoDownloadEpisodes
  }

  /**
   * Legacy `scanAddPodcastEpisodeAudioFile`: gives the file at `tempPath` its name and adds the episode, while no scan is at the podcast: a
   * scan would add the file as an episode of its own, or write the file list it had read before over the new one. True when the
   * episode was added. False (logged) when the file is no audio file or the item is gone; then nothing has the final name. Throws when
   * the rows cannot be written; then none was, and the complete file has its name.
   */
  protected async addDownloadedEpisode(dl: PodcastEpisodeDownload): Promise<boolean> {
    const { deps, ports } = this.ctx
    const { signal } = this.abort
    const probeData = await untilAborted(probe(deps().media, dl.tempPath), signal)
    if (this.stopped || !probeData) return false
    if ('error' in probeData) {
      logger.error(`[PodcastManager] Podcast Episode downloaded but failed to probe "${dl.tempPath}"`, probeData.error)
      return false
    }
    let hasStarted = false
    const turn = ports().scan.withLibraryItem(dl.libraryItem.id, async () => {
      if (this.stopped) return false
      hasStarted = true
      return this.placeAndAdd(dl, probeData)
    })
    // A stop does not wait for the scan that is at the podcast, but for the rows being written.
    return (await untilAborted(turn, signal)) ?? (hasStarted ? turn : false)
  }

  private async placeAndAdd(dl: PodcastEpisodeDownload, probeData: MediaProbeData): Promise<boolean> {
    const { db, ports, libraryItems: items } = this.ctx
    if (!(await this.hasItem(dl))) return false
    await this.place(dl)
    const libraryFile = await libraryFileFromPath(dl.targetPath, dl.targetRelPath)
    const item = libraryFile.ino ? ((await items.getExpandedById(dl.libraryItem.id)) as PodcastItem | null) : null
    if (this.stopped) return false
    if (!item) {
      // The file is gone (logged), or the podcast since the look above
      await rm(dl.targetPath, { force: true })
      return false
    }

    const { media } = item
    const now = new Date()
    const audioFile = { ...audioFileFromProbe(libraryFile, probeData), index: 1 }
    const episode = episodeFromRss(dl.rssPodcastEpisode, media.id, audioFile, now)
    // Episodes whose file was deleted, and which no scan has removed yet: two episodes must not share the file. Podcasts may give every
    // episode the same title, so only the same episode keeps its id, and with it the progress
    const stale = media.podcastEpisodes.filter((ep) => ep.audioFile?.metadata.path === dl.targetPath)
    const known = stale.find((ep) => isSameEpisode(ep, episode))
    const removed = stale.filter((ep) => ep !== known)
    const removedIds = removed.map((ep) => ep.id)
    if (known) Object.assign(episode, { id: known.id, index: known.index, createdAt: known.createdAt })
    // The path was free, so an entry that has it is that of a deleted file
    const libraryFiles = [...(item.libraryFiles ?? []).filter((file) => file.metadata.path !== dl.targetPath), libraryFile]
    // Legacy: the size was not kept up to date for podcasts in v2.20.0 and below
    const size = totalSize(libraryFiles)
    const kept = media.podcastEpisodes.filter((ep) => !removed.includes(ep))
    const episodes = known ? kept.map((ep) => (ep === known ? episode : ep)) : [...kept, episode]
    const numEpisodes = episodes.length
    db.transaction(
      (tx) => {
        if (removedIds.length) {
          tx.delete(mediaProgresses).where(inArray(mediaProgresses.mediaItemId, removedIds)).run()
          tx.delete(podcastEpisodes).where(inArray(podcastEpisodes.id, removedIds)).run()
        }
        if (known) tx.update(podcastEpisodes).set(episode).where(eq(podcastEpisodes.id, known.id)).run()
        else tx.insert(podcastEpisodes).values(episode).run()
        tx.update(libraryItems).set({ libraryFiles, size, updatedAt: now }).where(eq(libraryItems.id, item.id)).run()
        if (media.numEpisodes !== numEpisodes) tx.update(podcasts).set({ numEpisodes, updatedAt: now }).where(eq(podcasts.id, media.id)).run()
      },
      { behavior: 'immediate' }
    )
    // Legacy clears `libraryItemsPodcastFilters` countCache here (`models/PodcastEpisode.js` afterCreate); nothing ports it yet.
    // Whoever ports the cache must clear it here.
    Object.assign(item, { libraryFiles, size, updatedAt: now })
    Object.assign(media, { numEpisodes, podcastEpisodes: episodes })

    // Has its own transactions and events, as in `removeOldestEpisode`
    if (!this.stopped) await removeMediaItemsFromPlaylists({ db, ports: ports() }, removedIds).catch((error) => logger.error(`[PodcastManager] Failed to remove replaced episodes of podcast "${media.title}" from playlists`, error))
    if (dl.isAutoDownload) {
      await this.removeOldestEpisode(item, episode.id).catch((error) => logger.error(`[PodcastManager] Failed to remove the oldest episode of podcast "${media.title}"`, error))
    }
    if (this.stopped) return true

    const { notifications, realtime } = ports()
    realtime.libraryItemEmitter('item_updated', item)
    const added = { ...podcastEpisodeToOldJSONExpanded(episode, item.id), libraryItem: libraryItemToOldJSONExpanded(item) }
    this.emitForItem(item, 'episode_added', added)
    if (dl.isAutoDownload) void notifications.onPodcastEpisodeDownloaded(item, episode)
    return true
  }

  /**
   * The `maxEpisodesToKeep` half of legacy `scanAddPodcastEpisodeAudioFile` with `getRemoveOldestEpisode`: over the limit, the oldest dated
   * episode but the one just downloaded goes, with its file, progress and playlist entries (on `item` too). It stays when its file cannot be removed.
   */
  private async removeOldestEpisode(item: PodcastItem, justDownloadedId: string): Promise<void> {
    const { db, ports } = this.ctx
    const { media } = item
    const publishedAt = (ep: PodcastEpisodeRow) => ep.publishedAt?.valueOf() ?? Number.NaN
    const dated = media.podcastEpisodes.filter((ep) => !Number.isNaN(publishedAt(ep)))
    if (this.stopped || !media.maxEpisodesToKeep || dated.length <= media.maxEpisodesToKeep) return
    logger.info(`[PodcastManager] # of episodes (${dated.length}) exceeds max episodes to keep (${media.maxEpisodesToKeep})`)

    const oldest = dated.filter((ep) => ep.id !== justDownloadedId).reduce<PodcastEpisodeRow | null>((a, b) => (a && publishedAt(a) <= publishedAt(b) ? a : b), null)
    if (!oldest?.audioFile) return
    logger.info(`[PodcastManager] Deleting oldest episode "${oldest.title}"`)
    const { ino, metadata } = oldest.audioFile
    const kept = media.podcastEpisodes.filter((ep) => ep.id !== oldest.id)
    const keptPaths = new Set(kept.map((ep) => ep.audioFile?.metadata.path)) // episodes may share a file
    if (!keptPaths.has(metadata.path) && !(await removeFile(metadata.path))) {
      logger.warn(`[PodcastManager] Failed to remove oldest episode "${oldest.title}"`)
      return
    }

    // The file is gone: its rows go too, even when the service stopped meanwhile. An inode can already belong to a newer file.
    const isKept = (file: LibraryFileObject) => keptPaths.has(file.metadata.path) || (file.ino !== ino && file.metadata.path !== metadata.path)
    const updatedAt = new Date()
    db.transaction(
      (tx) => {
        // Read again: another request may have changed the item while the file was removed
        const row = tx.select({ libraryFiles: libraryItems.libraryFiles }).from(libraryItems).where(eq(libraryItems.id, item.id)).get()
        const libraryFiles = (row?.libraryFiles ?? []).filter(isKept)
        const size = totalSize(libraryFiles)
        tx.delete(mediaProgresses).where(eq(mediaProgresses.mediaItemId, oldest.id)).run()
        tx.delete(podcastEpisodes).where(eq(podcastEpisodes.id, oldest.id)).run()
        const numEpisodes = tx.select({ id: podcastEpisodes.id }).from(podcastEpisodes).where(eq(podcastEpisodes.podcastId, media.id)).all().length
        tx.update(libraryItems).set({ libraryFiles, size, updatedAt }).where(eq(libraryItems.id, item.id)).run()
        tx.update(podcasts).set({ numEpisodes, updatedAt }).where(eq(podcasts.id, media.id)).run()
        Object.assign(item, { libraryFiles, size, updatedAt })
        Object.assign(media, { numEpisodes, updatedAt, podcastEpisodes: kept })
      },
      { behavior: 'immediate' }
    )
    // Has its own transactions and events. Entries left by a stop or an error here are not shown, and the start-up clean-up removes them.
    if (this.stopped) return
    await removeMediaItemsFromPlaylists({ db, ports: ports() }, [oldest.id]).catch((error) => logger.error(`[PodcastManager] Failed to remove episode "${oldest.title}" from playlists`, error))
  }

  /** Legacy `startPodcastEpisodeDownload` up to its first await: queue it while another one runs, else start it. */
  private startDownload(dl: PodcastEpisodeDownload): void {
    if (this.stopped) return
    const { tasks } = this.ctx.ports()
    if (this.current) {
      // The same URL is refused per library item only: one podcast can exist in several libraries
      const isSame = (d: PodcastEpisodeDownload) => d.url === dl.url && d.libraryItem.id === dl.libraryItem.id
      if (this.queue.some(isSame)) {
        logger.warn(`[PodcastManager] Episode already in queue: "${this.current.episodeTitle}"`) // legacy names the running one
      } else if (isSame(this.current)) {
        logger.warn(`[PodcastManager] Episode download already in progress for "${dl.episodeTitle}"`)
      } else {
        this.queue.push(dl)
        this.emitForItem(dl.libraryItem, 'episode_download_queued', dl.toJSONForClient())
      }
      return
    }

    const task = tasks.createAndAddTask(
      'download-podcast-episode',
      { text: 'Downloading episode', key: 'MessageDownloadingEpisode' },
      { text: `Downloading episode "${dl.episodeTitle}".`, key: 'MessageTaskDownloadingEpisodeDescription', subs: [dl.episodeTitle] },
      false,
      { libraryId: dl.libraryId, libraryItemId: dl.libraryItemId }
    )
    this.emitForItem(dl.libraryItem, 'episode_download_started', dl.toJSONForClient())
    this.current = dl
    this.running = this.run(dl, task).catch((error) => logger.error('[PodcastManager] Podcast Episode download failed', error))
  }

  /** The rest of legacy `startPodcastEpisodeDownload`: download, report, start the next one. Silent once stopped. */
  private async run(dl: PodcastEpisodeDownload, task: TaskHandle): Promise<void> {
    const success = await this.download(dl).catch((error) => {
      logger.error('[PodcastManager] Podcast Episode download failed', error)
      return false
    })
    if (this.stopped) return

    const { tasks, watcher } = this.ctx.ports()
    const report = () => {
      if (success) {
        logger.info(`[PodcastManager] Successfully downloaded podcast episode "${dl.episodeTitle}"`)
        task.setFinished()
      } else {
        task.setFailed({ text: 'Failed', key: 'MessageTaskFailed' })
      }
      dl.setFinished(success)
      tasks.taskFinished(task)
      this.emitForItem(dl.libraryItem, 'episode_download_finished', dl.toJSONForClient())
    }
    // Each step on its own: a throw in one would leave the folder ignored by the watcher, or block the queue, for good
    for (const step of [report, () => watcher.removeIgnoreDir(dl.libraryItem.path!), () => watcher.unignoreDownloadingPath(dl.targetPath)]) {
      try {
        step()
      } catch (error) {
        logger.error(`[PodcastManager] Failed to finish up after the download of podcast episode "${dl.episodeTitle}"`, error)
      }
    }

    this.current = null
    const next = this.queue.shift()
    if (next) this.startDownload(next)
  }

  /** Downloads and adds the episode: tagged by ffmpeg first, then untagged unless the request itself failed. */
  private async download(dl: PodcastEpisodeDownload): Promise<boolean> {
    if (!(await this.hasItem(dl))) return false // deleted while the download was queued: its folder must not come back
    // e.g. "/tagesschau 20 Uhr.mp3" becomes "/tagesschau 20 Uhr (<id>).mp3": podcasts where every title is the same (legacy issue #1802)
    if (!(await isFree(dl.targetPath))) dl.setAppendRandomId(true)

    const { config, deps, ports } = this.ctx
    const { watcher } = ports()
    const folder = dl.libraryItem.path! // a podcast item is always a folder
    watcher.addIgnoreDir(folder)
    watcher.ignoreDownloadingPath(dl.targetPath)
    if (!(await pathExists(folder))) {
      logger.warn(`[PodcastManager] Podcast episode download: Podcast folder no longer exists at "${folder}" - Creating it`)
      await mkdir(folder)
    }

    const net: DownloadNet = { ssrf: config.ssrf, podcastDownloadTimeout: config.podcastDownloadTimeout, hooks: this.opts.fetchHooks }
    const { signal } = this.abort
    const tagged = await downloadPodcastEpisode(dl, deps().media, net, signal)
    if (tagged.success && (await this.addOrRemove(dl))) return true
    if (tagged.isRequestError) return false // nothing was written
    // Stopping: the abort is not a failed download, so no retry; `addOrRemove` kept a complete file
    if (this.stopped) return tagged.success ? false : this.removeOnStop(dl)
    if (!(await this.hasItem(dl))) {
      await rm(dl.tempPath, { force: true })
      return false
    }

    // ffmpeg or ffprobe failed: the feed may have the wrong extension or file type (legacy issue #3837), or ffmpeg wrote no streams
    logger.info('[PodcastManager] Retrying episode download without tagging')
    try {
      await downloadFile(dl.url, dl.tempPath, net, signal)
    } catch (error) {
      if (this.stopped) return this.removeOnStop(dl)
      logger.error('[PodcastManager] Podcast Episode download failed', error)
      await rm(dl.tempPath, { force: true })
      return false
    }
    return this.addOrRemove(dl)
  }

  private async hasItem(dl: PodcastEpisodeDownload): Promise<boolean> {
    if (await this.ctx.libraryItems.getExpandedById(dl.libraryItem.id)) return true
    logger.error(`[PodcastManager] Podcast episode download: library item was not found ${dl.libraryItem.id}`)
    return false
  }

  /** Gives the complete file its name, another one when the name was taken since the download began. */
  private async place(dl: PodcastEpisodeDownload): Promise<void> {
    if (!(await isFree(dl.targetPath))) {
      const { watcher } = this.ctx.ports()
      watcher.unignoreDownloadingPath(dl.targetPath)
      dl.setAppendRandomId(true)
      watcher.ignoreDownloadingPath(dl.targetPath)
    }
    await rename(dl.tempPath, dl.targetPath)
  }

  /** Removes the partial file; storage that hangs must not use up the shutdown's time. */
  private async removeOnStop(dl: PodcastEpisodeDownload): Promise<false> {
    await Promise.race([rm(dl.tempPath, { force: true }), Bun.sleep(REMOVE_ON_STOP_MS)])
    return false
  }

  private async addOrRemove(dl: PodcastEpisodeDownload): Promise<boolean> {
    try {
      if (!this.stopped && (await this.addDownloadedEpisode(dl))) return true
    } catch (error) {
      await rm(dl.tempPath, { force: true }) // it is still there when the file could not get its name
      throw error
    }
    if (this.stopped) {
      // The file is complete: the next scan adds it. It has its name already when the stop came after that
      if (!(await isFree(dl.tempPath))) await this.place(dl)
      return false
    }
    logger.error('[PodcastManager] Failed to scan and add podcast episode audio file - removing file')
    await rm(dl.tempPath, { force: true })
    return false
  }
}
