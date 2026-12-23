import { mkdir, rm } from 'node:fs/promises'
import type { BackgroundService } from '../background'
import type { LibraryFolderRow } from '../db/schema'
import { pathExists } from '../lib/legacy-utils'
import { logger } from '../lib/logger'
import type { RssPodcastEpisode } from '../lib/podcast-feed'
import type { SafeFetchHooks } from '../lib/safe-fetch'
import type { DownloadQueueDetails, EpisodeDownloadJSON, PodcastDownloadPort, TaskHandle } from '../ports'
import type { PortContext } from '../ports/context'
import type { LibraryItemExpanded } from '../services/library-items'
import { downloadFile, downloadPodcastEpisode, type DownloadNet } from './download-episode'
import { PodcastEpisodeDownload } from './episode-download'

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

  /** Aborts the running download (fetch and ffmpeg), drops the queue, starts and emits nothing more. */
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

  // PD4 implements it; until then the no-op port's answer
  runEpisodeCheck(_item: LibraryItemExpanded): Promise<boolean> {
    return Promise.resolve(false)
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
    if (await pathExists(dl.targetPath)) dl.setAppendRandomId(true)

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
    // Stopping: the abort is not a failed download, so no retry
    if (tagged.isRequestError || this.stopped) return false

    // ffmpeg or ffprobe failed: the feed may have the wrong extension or file type (legacy issue #3837), or ffmpeg wrote no streams
    logger.info('[PodcastManager] Retrying episode download without tagging')
    try {
      await downloadFile(dl.url, dl.targetPath, net, signal)
    } catch (error) {
      if (!this.stopped) logger.error('[PodcastManager] Podcast Episode download failed', error)
      return false
    }
    return this.addOrRemove(dl)
  }

  private async addOrRemove(dl: PodcastEpisodeDownload): Promise<boolean> {
    if (this.stopped) return false // the file stays, as when legacy's process is killed
    if (await this.addDownloadedEpisode(dl)) return true
    if (this.stopped) return false
    logger.error('[PodcastManager] Failed to scan and add podcast episode audio file - removing file')
    await rm(dl.targetPath, { recursive: true, force: true })
    return false
  }
}
