import { and, eq, isNotNull, sql } from 'drizzle-orm'
import type { BackgroundService } from '../background'
import { libraryItems, podcasts } from '../db/schema'
import { cleanupExpiredSessions, deactivateExpiredApiKeys, runStartupCleanup } from '../db/startup-cleanup'
import { schedule, type CronTask } from '../lib/cron'
import { cronValidate } from '../lib/cron-validate'
import { logger } from '../lib/logger'
import type { CronPort, LibraryItemExpanded } from '../ports'
import type { PortContext } from '../ports/context'
import { isPodcastMedia } from '../services/library-items'
import type { LibraryWithFolders } from '../services/libraries'

type Scheduler = { schedule(expression: string, fn: () => unknown): CronTask; validate(expression: string): boolean }

interface LibraryScanCron {
  libraryId: string
  expression: string
  task: CronTask
}

interface PodcastCron {
  libraryItemIds: string[]
  expression: string
  task: CronTask
}

/** Legacy `CronManager.js`: the nightly cleanup, the library scan crons and the podcast episode check crons. */
export class CronService implements CronPort, BackgroundService {
  /** How long `stop()` waits for a running check or cleanup; a field so tests can shorten it. */
  stopTimeoutMs = 5000

  private libraryScanCrons: LibraryScanCron[] = []
  private podcastCrons: PodcastCron[] = []
  private podcastCronExpressionsExecuting: string[] = []
  private sessionCleanupTask: CronTask | undefined
  /** Every library scan and podcast task not stopped yet, also one that `removeCronForLibrary` left running. */
  private readonly tasks = new Set<CronTask>()
  /** Podcast checks and nightly cleanups in progress, for `stop()`. */
  private readonly running = new Set<Promise<void>>()
  private stopped = false
  /** Goes up when `stop()` or `reload()` drops the crons: a podcast check started before ends before its next item and changes nothing, also when its cron has left the list since. */
  private generation = 0
  /** Goes up with every cron update from outside, so `reload()` knows that what it read may be old. */
  private updates = 0

  constructor(
    private readonly ctx: PortContext,
    private readonly scheduler: Scheduler = { schedule, validate: cronValidate }
  ) {}

  /** The start-up cleanup (P3-R5: legacy runs it in `Database.init`, before the crons), then legacy `init`. */
  async start(): Promise<void> {
    this.stopped = false
    await runStartupCleanup(this.ctx.db)
    if (this.stopped) return
    // Every day at 00:30.
    this.sessionCleanupTask ??= this.scheduler.schedule('30 0 * * *', () => this.track(this.runOpenSessionCleanup()))
    await this.reload()
  }

  /** Stops every task, then waits for a running check or cleanup, at most `stopTimeoutMs`: a hung feed must not block the exit. HTTP requests can still call in afterwards: nothing is scheduled then. */
  async stop(): Promise<void> {
    this.stopped = true
    this.sessionCleanupTask?.stop()
    this.sessionCleanupTask = undefined
    this.dropCrons()
    if (!this.running.size) return

    let timer: ReturnType<typeof setTimeout> | undefined
    await Promise.race([Promise.all(this.running), new Promise((resolve) => (timer = setTimeout(resolve, this.stopTimeoutMs)))])
    clearTimeout(timer)
  }

  /** The reads come first and the swap is synchronous, so overlapping reloads never leave two crons for one library. A cron update during the reads makes them run again: its value is newer. */
  async reload(): Promise<void> {
    let libraries: LibraryWithFolders[]
    let itemIdsByExpression: Map<string, string[]>
    let updates: number
    do {
      updates = this.updates
      libraries = await this.ctx.libraries.getAllWithFolders()
      itemIdsByExpression = await this.podcastItemIdsByExpression()
      if (this.stopped) return
    } while (updates !== this.updates)

    this.dropCrons()
    for (const library of libraries) {
      const expression = library.settings?.autoScanCronExpression
      if (!expression) continue
      if (this.scheduler.validate(expression)) {
        this.startCronForLibrary(library, expression)
      } else {
        // Legacy does not start at all (porting/watcher-cron.md).
        logger.error(`[CronManager] Invalid auto scan cron expression "${expression}" for library ${library.id} - not starting library scan cron`)
      }
    }
    if (!itemIdsByExpression.size) return
    logger.debug(`[CronManager] Found ${itemIdsByExpression.size} podcast episode schedules to start`)
    for (const [expression, libraryItemIds] of itemIdsByExpression) this.startPodcastCron(expression, libraryItemIds)
  }

  private dropCrons(): void {
    for (const task of this.tasks) task.stop()
    this.tasks.clear()
    this.generation++
    this.libraryScanCrons = []
    this.podcastCrons = []
    this.podcastCronExpressionsExecuting = []
  }

  private addTask(expression: string, fn: () => unknown): CronTask {
    const task = this.scheduler.schedule(expression, fn)
    this.tasks.add(task)
    return task
  }

  private stopTask(task: CronTask): void {
    task.stop()
    this.tasks.delete(task)
  }

  private track(run: Promise<void>): Promise<void> {
    const tracked = run.finally(() => this.running.delete(tracked))
    this.running.add(tracked)
    return tracked
  }

  /**
   * Closes share sessions not updated in 24 hours and playback sessions not updated in 36 hours, deletes expired auth
   * sessions, deactivates expired API keys. A failing step does not skip the others (porting/watcher-cron.md).
   */
  async runOpenSessionCleanup(): Promise<void> {
    logger.debug('[CronManager] Open session cleanup cron executing')
    const steps: Array<() => unknown> = [
      () => this.ctx.deps().shares.closeStaleOpenShareSessions(),
      () => this.ctx.deps().areas.playback.playbackSessions.closeStaleOpenSessions(),
      () => cleanupExpiredSessions(this.ctx.db),
      () => deactivateExpiredApiKeys(this.ctx.db)
    ]
    for (const step of steps) {
      try {
        await step()
      } catch (error) {
        logger.error('[CronManager] Open session cleanup step failed', error)
      }
    }
  }

  // --- library scans

  private startCronForLibrary(library: LibraryWithFolders, expression: string): void {
    logger.debug(`[CronManager] Init library scan cron for ${library.name} on schedule ${expression}`)
    const task = this.addTask(expression, () => this.runLibraryScan(library.id))
    this.libraryScanCrons.push({ libraryId: library.id, expression, task })
  }

  /** Starts the scan without awaiting it, as legacy; a failure is logged (porting/watcher-cron.md). */
  private async runLibraryScan(libraryId: string): Promise<void> {
    const failed = (error: unknown) => logger.error('[CronManager] Library scan cron failed', error)
    try {
      const library = await this.ctx.libraries.findByIdWithFolders(libraryId)
      if (this.stopped) return
      if (!library) {
        logger.error(`[CronManager] Library not found for scan cron ${libraryId}`)
        return
      }
      logger.debug(`[CronManager] Library scan cron executing for ${library.name}`)
      this.ctx.ports().scan.scan(library, false).catch(failed)
    } catch (error) {
      failed(error)
    }
  }

  /** Does not stop the task: legacy bug, kept (porting/watcher-cron.md). */
  removeCronForLibrary(library: LibraryWithFolders): void {
    logger.debug(`[CronManager] Removing library scan cron for ${library.name}`)
    this.libraryScanCrons = this.libraryScanCrons.filter((lsc) => lsc.libraryId !== library.id)
  }

  /** Throws on an invalid expression, after the old cron is gone, as legacy. */
  updateLibraryScanCron(library: LibraryWithFolders): void {
    if (this.stopped) return
    this.updates++
    const expression = library.settings?.autoScanCronExpression
    const existingCron = this.libraryScanCrons.find((lsc) => lsc.libraryId === library.id)
    if (existingCron && existingCron.expression === expression) return

    if (existingCron) {
      this.stopTask(existingCron.task)
      this.removeCronForLibrary(library)
    }
    if (expression) this.startCronForLibrary(library, expression)
  }

  // --- podcast episode checks

  /** Auto-download podcasts by schedule, in table order. The inner join skips a podcast without a library item (P3-R7). */
  private async podcastItemIdsByExpression(): Promise<Map<string, string[]>> {
    const rows = await this.ctx.db
      .select({ expression: podcasts.autoDownloadSchedule, libraryItemId: libraryItems.id })
      .from(podcasts)
      .innerJoin(libraryItems, and(eq(libraryItems.mediaId, podcasts.id), eq(libraryItems.mediaType, 'podcast')))
      .where(and(eq(podcasts.autoDownloadEpisodes, true), isNotNull(podcasts.autoDownloadSchedule)))
      .orderBy(sql`${podcasts}.rowid`)
    const byExpression = new Map<string, string[]>()
    for (const { expression, libraryItemId } of rows) {
      const ids = byExpression.get(expression!)
      if (ids) ids.push(libraryItemId)
      else byExpression.set(expression!, [libraryItemId])
    }
    return byExpression
  }

  private startPodcastCron(expression: string, libraryItemIds: string[]): void {
    try {
      if (!this.scheduler.validate(expression)) {
        logger.error(`[CronManager] Invalid auto download schedule cron expression "${expression}" - not starting podcast episode check cron`)
        return
      }

      logger.debug(`[CronManager] Scheduling podcast episode check cron "${expression}" for ${libraryItemIds.length} item(s)`)
      const task = this.addTask(expression, () => {
        if (this.podcastCronExpressionsExecuting.includes(expression)) {
          logger.warn(`[CronManager] Podcast cron "${expression}" is already executing`)
          return
        }
        return this.track(this.executePodcastCron(expression))
      })
      this.podcastCrons.push({ libraryItemIds, expression, task })
    } catch (error) {
      logger.error(`[PodcastManager] Failed to schedule podcast cron ${expression}`, error)
    }
  }

  /** An item whose load or check fails is logged and stays in the cron (porting/watcher-cron.md). */
  private async executePodcastCron(expression: string): Promise<void> {
    const podcastCron = this.podcastCrons.find((cron) => cron.expression === expression)
    if (!podcastCron) {
      logger.error(`[CronManager] Podcast cron not found for expression ${expression}`)
      return
    }
    this.podcastCronExpressionsExecuting.push(expression)
    const { generation } = this
    const dropped = () => generation !== this.generation
    const dropItem = (id: string) => (podcastCron.libraryItemIds = podcastCron.libraryItemIds.filter((lid) => lid !== id))
    const failed = (error: unknown) => logger.error('[CronManager] Podcast episode check failed', error)

    const libraryItemIds = podcastCron.libraryItemIds
    logger.debug(`[CronManager] Start executing podcast cron ${expression} for ${libraryItemIds.length} item(s)`)

    const items: LibraryItemExpanded[] = []
    for (const libraryItemId of libraryItemIds) {
      try {
        const libraryItem = await this.ctx.libraryItems.getExpandedById(libraryItemId)
        if (dropped()) return
        if (libraryItem) {
          items.push(libraryItem)
        } else {
          logger.error(`[CronManager] Library item ${libraryItemId} not found for episode check cron ${expression}`)
          dropItem(libraryItemId)
        }
      } catch (error) {
        failed(error)
      }
    }

    for (const libraryItem of items) {
      if (dropped()) return
      try {
        const keepAutoDownloading = await this.ctx.ports().podcastDownloads.runEpisodeCheck(libraryItem)
        if (!keepAutoDownloading) dropItem(libraryItem.id)
      } catch (error) {
        failed(error)
      }
    }
    if (dropped()) return

    if (!podcastCron.libraryItemIds.length) {
      // The expression stays marked as executing: legacy bug, kept (porting/watcher-cron.md).
      this.removePodcastEpisodeCron(podcastCron)
      return
    }

    logger.debug(`[CronManager] Finished executing podcast cron ${expression} for ${items.length} item(s)`)
    this.podcastCronExpressionsExecuting = this.podcastCronExpressionsExecuting.filter((exp) => exp !== expression)
  }

  private removePodcastEpisodeCron(podcastCron: PodcastCron): void {
    logger.info(`[CronManager] Stopping & removing podcast episode cron for ${podcastCron.expression}`)
    this.stopTask(podcastCron.task)
    this.podcastCrons = this.podcastCrons.filter((pc) => pc.expression !== podcastCron.expression)
  }

  checkUpdatePodcastCron(libraryItem: LibraryItemExpanded): void {
    if (this.stopped) return
    this.updates++
    // Remove from old cron by library item id
    const existingCron = this.podcastCrons.find((pc) => pc.libraryItemIds.includes(libraryItem.id))
    if (existingCron) {
      existingCron.libraryItemIds = existingCron.libraryItemIds.filter((lid) => lid !== libraryItem.id)
      if (!existingCron.libraryItemIds.length) this.removePodcastEpisodeCron(existingCron)
    }

    // Add to cron or start new cron
    const { media } = libraryItem
    if (!isPodcastMedia(media) || !media.autoDownloadEpisodes || !media.autoDownloadSchedule) return
    const cronMatchingExpression = this.podcastCrons.find((pc) => pc.expression === media.autoDownloadSchedule)
    if (cronMatchingExpression) {
      cronMatchingExpression.libraryItemIds.push(libraryItem.id)
      logger.info(`[CronManager] Added podcast "${media.title || undefined}" to auto dl episode cron "${cronMatchingExpression.expression}"`)
    } else {
      this.startPodcastCron(media.autoDownloadSchedule, [libraryItem.id])
    }
  }

  /** Legacy's settings route calls `backupManager.updateCronSchedule()` itself (`MiscController.js:212`). */
  updateBackupCronSchedule(): void {
    this.ctx.ports().backups.updateCronSchedule()
  }
}
