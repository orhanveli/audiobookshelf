import { lstat, mkdir, rm } from 'node:fs/promises'
import type { BackgroundService } from '../background'
import type { LibraryFolderRow } from '../db/schema'
import { pathExists } from '../lib/legacy-utils'
import { logger } from '../lib/logger'
import type { RssPodcastEpisode } from '../lib/podcast-feed'
import type { SafeFetchHooks } from '../lib/safe-fetch'
import type { DownloadQueueDetails, EpisodeDownloadJSON, PodcastDownloadPort, TaskHandle } from '../ports'
import type { PortContext } from '../ports/context'
import type { LibraryItemExpanded } from '../services/library-items'
import type { PodcastItem } from '../services/podcasts/check-new'
import { downloadFile, downloadPodcastEpisode, type DownloadNet } from './download-episode'
import { PodcastEpisodeDownload } from './episode-download'

const REMOVE_ON_STOP_MS = 2000 // of the 10 s all services share (`SHUTDOWN_TIMEOUT_MS`)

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

  /** Aborts the running download (fetch and ffmpeg) and removes its partial file, drops the queue, starts and emits nothing more. */
  async stop(): Promise<void> {
    this.queue = []
    this.abort.abort()
    await this.running
    this.current = null
  }

  getDownloadQueueDetails(libraryId?: string): DownloadQueueDetails {
    const current = libraryId && this.current?.libraryId !== libraryId ? null : this.current
    return {
      currentDownload: current?.toJSONForClient(),
      queue: this.queue.filter((d) => !libraryId || d.libraryId === libraryId).map((d) => d.toJSONForClient())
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
    const kept = this.queue.filter((d) => d.libraryItemId !== libraryItemId)
    logger.info(`[PodcastManager] Clearing downloads in queue for item "${libraryItemId}" (${this.queue.length - kept.length})`)
    this.queue = kept
    this.ctx.ports().realtime.emitter('episode_download_queue_cleared', libraryItemId)
  }

  /** Legacy `downloadPodcastEpisodes`: an episode that cannot be set up (bad or missing enclosure URL) ends the batch there. */
  downloadEpisodes(item: LibraryItemExpanded, episodes: unknown[], isAutoDownload = false): void {
    try {
      for (const ep of episodes) this.startDownload(PodcastEpisodeDownload.create(ep as RssPodcastEpisode, item, isAutoDownload, item.libraryId))
    } catch (error) {
      logger.error('[PodcastManager] Failed to queue podcast episode downloads', error)
    }
  }

  // PD5 implements it; until then nothing happens, as with the no-op port
  createPodcastsFromFeedUrls(_urls: string[], _folder: LibraryFolderRow, _autoDownloadEpisodes: boolean): void {}

  /** Legacy `runEpisodeCheck` (cron): false when auto download is off, which too many failed checks in a row (`MAX_FAILED_EPISODE_CHECKS`) cause. */
  async runEpisodeCheck(libraryItem: LibraryItemExpanded): Promise<boolean> {
    const item = libraryItem as PodcastItem // the cron passes podcasts only
    const { id, media } = item
    const { checkNew } = this.ctx.deps().areas.podcasts
    const lastEpisodeCheck = media.lastEpisodeCheck?.valueOf() || 0
    const latestEpisodePublishedAt = Math.max(0, ...media.podcastEpisodes.map((ep) => ep.publishedAt?.valueOf() || 0))
    logger.info(
      `[PodcastManager] runEpisodeCheck: "${media.title}" | Last check: ${new Date(lastEpisodeCheck)} | ${latestEpisodePublishedAt ? `Latest episode pubDate: ${new Date(latestEpisodePublishedAt)}` : 'No latest episode'}`
    )

    // `lastEpisodeCheck` is the current time when a podcast is added
    const dateToCheckForEpisodesAfter = latestEpisodePublishedAt || lastEpisodeCheck
    logger.debug(`[PodcastManager] runEpisodeCheck: "${media.title}" checking for episodes after ${new Date(dateToCheckForEpisodesAfter)}`)
    const newEpisodes = await checkNew.checkPodcastForNewEpisodes(item, dateToCheckForEpisodesAfter, media.maxNewEpisodesToDownload as number)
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
   * Legacy `scanAddPodcastEpisodeAudioFile` for the current download: true when the episode was added.
   * shortcut: the file is kept but no episode row is written, PD3 implements it.
   */
  protected addDownloadedEpisode(_dl: PodcastEpisodeDownload): Promise<boolean> {
    return Promise.resolve(true)
  }

  /** Legacy `startPodcastEpisodeDownload` up to its first await: queue it while another one runs, else start it. */
  private startDownload(dl: PodcastEpisodeDownload): void {
    if (this.stopped) return
    const { realtime, tasks } = this.ctx.ports()
    if (this.current) {
      // The same URL is refused per library item only: one podcast can exist in several libraries
      const isSame = (d: PodcastEpisodeDownload) => d.url === dl.url && d.libraryItem.id === dl.libraryItem.id
      if (this.queue.some(isSame)) {
        logger.warn(`[PodcastManager] Episode already in queue: "${this.current.episodeTitle}"`) // legacy names the running one
      } else if (isSame(this.current)) {
        logger.warn(`[PodcastManager] Episode download already in progress for "${dl.episodeTitle}"`)
      } else {
        this.queue.push(dl)
        realtime.emitter('episode_download_queued', dl.toJSONForClient())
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
    realtime.emitter('episode_download_started', dl.toJSONForClient())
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

    const { realtime, tasks, watcher } = this.ctx.ports()
    const report = () => {
      if (success) {
        logger.info(`[PodcastManager] Successfully downloaded podcast episode "${dl.episodeTitle}"`)
        task.setFinished()
      } else {
        task.setFailed({ text: 'Failed', key: 'MessageTaskFailed' })
      }
      dl.setFinished(success)
      tasks.taskFinished(task)
      realtime.emitter('episode_download_finished', dl.toJSONForClient())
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
    // e.g. "/tagesschau 20 Uhr.mp3" becomes "/tagesschau 20 Uhr (<id>).mp3": podcasts where every title is the same (legacy issue #1802)
    // Only ENOENT means free (a storage error does not), so the path is this download's own: it may be written and, on failure, removed
    const isFree = await lstat(dl.targetPath).then(() => false, (error) => error.code === 'ENOENT')
    if (!isFree) dl.setAppendRandomId(true)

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
    // Stopping: the abort is not a failed download, so no retry; a complete file stays for the next scan
    if (this.stopped) return tagged.success ? false : this.removeOnStop(dl)

    // ffmpeg or ffprobe failed: the feed may have the wrong extension or file type (legacy issue #3837), or ffmpeg wrote no streams
    logger.info('[PodcastManager] Retrying episode download without tagging')
    try {
      await downloadFile(dl.url, dl.targetPath, net, signal)
    } catch (error) {
      if (this.stopped) return this.removeOnStop(dl)
      logger.error('[PodcastManager] Podcast Episode download failed', error)
      await rm(dl.targetPath, { force: true })
      return false
    }
    return this.addOrRemove(dl)
  }

  /** Removes the partial file, which a later scan would add as an episode; storage that hangs must not use up the shutdown's time. */
  private async removeOnStop(dl: PodcastEpisodeDownload): Promise<false> {
    await Promise.race([rm(dl.targetPath, { force: true }), Bun.sleep(REMOVE_ON_STOP_MS)])
    return false
  }

  private async addOrRemove(dl: PodcastEpisodeDownload): Promise<boolean> {
    if (this.stopped) return false // the file is complete: it stays for the next scan
    if (await this.addDownloadedEpisode(dl)) return true
    if (this.stopped) return false
    logger.error('[PodcastManager] Failed to scan and add podcast episode audio file - removing file')
    await rm(dl.targetPath, { force: true })
    return false
  }
}
