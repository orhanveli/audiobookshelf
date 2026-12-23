// The Plan 3 seam (plan index, "The Plan 3 seam"): Plan 2 handlers reach Socket.IO, the scanner, watcher, cron, task manager,
// podcast downloads, transcoding, ffmpeg tools, backups, notifications and email only through these ports (`deps.ports`).
// Each method is named after the legacy call it replaces. `ports/real.ts` builds the implementations; `ports/noop.ts` is left for the tests' recording ports.
import type { EreaderDevice, Notification } from './db/json-types'
import type { LibraryFolderRow, PodcastEpisodeRow } from './db/schema'
import type { UploadedFile } from './lib/http-types'
import type { OpenPlaybackSession } from './serializers/playback-session'
import type { LibraryItemExpanded } from './services/library-items'
import type { LibraryWithFolders } from './services/libraries'
import type { AuthedUser } from './services/tokens'

export type { LibraryItemExpanded, OpenPlaybackSession }

/**
 * The answer of a legacy manager that writes its own response (`EmailManager`, `BackupManager`). Success: `value`, which the
 * handler sends as legacy does. Failure: the handler answers `res.status(status).send(message)` (`text/html`), or
 * `res.sendStatus(status)` when there is no `message`.
 */
export type PortResult<T = void> = { ok: true; value: T } | { ok: false; status: number; message?: string }

/** Legacy `@typedef TaskString` (`objects/Task.js:4-8`): the English text plus the client's i18n key and substitutions. */
export type TaskString = { text: string; key: string; subs?: (string | number)[] }

/** Legacy `SocketAuthority` (`SocketAuthority.js:30-150`). */
export interface RealtimePort {
  emitter(event: string, data: unknown, filter?: (user: AuthedUser) => boolean): void
  clientEmitter(userId: string, event: string, data: unknown): void
  adminEmitter(event: string, data: unknown): void
  libraryItemEmitter(event: string, item: LibraryItemExpanded): void
  libraryItemsEmitter(event: string, items: LibraryItemExpanded[]): void
  getUsersOnline(): unknown[]
  /** Call after a write that changes what a user may see or do, or removes them; without an id after one that may change any user. Legacy shares one user object, so it needs no call. */
  usersChanged(userId?: string): void
}

/** Legacy `Task.toJSON()` (`objects/Task.js:39-59`), keys in this order. */
export interface TaskJSON {
  id: string
  action: string
  data: Record<string, unknown>
  title: string
  titleKey: string | null
  titleSubs: (string | number)[] | null
  description: string | null
  descriptionKey: string | null
  descriptionSubs: (string | number)[] | null
  error: string | null
  errorKey: string | null
  errorSubs: (string | number)[] | null
  showSuccess: boolean
  isFailed: boolean
  isFinished: boolean
  startedAt: number
  finishedAt: number | null
}

/** A task created through `TaskPort.createAndAddTask` or `createTask` (legacy `Task`). */
export interface TaskHandle {
  /** uuid v4, set at creation (legacy `setData`). */
  readonly id: string
  readonly action: string
  /** `task.data`: a copy of the `data` given at creation, which the caller may extend before finishing (`Scanner.js:557` sets `scanResults`). */
  data: Record<string, unknown>
  /** `task.setFinished(newDescriptionString = null, clearDescription = false)`. */
  setFinished(desc?: TaskString | null, clearDescription?: boolean): void
  setFailed(msg: TaskString): void
  toJSON(): TaskJSON
}

/** Legacy `TaskManager` (and `AudioMetadataManager.getQueuedTaskData` for `queuedEmbedMetadata`). */
export interface TaskPort {
  tasksJSON(): unknown[]
  createAndAddTask(action: string, title: TaskString, description: TaskString | null, showSuccess: boolean, data?: Record<string, unknown>): TaskHandle
  /** `TaskManager.taskFinished(task)`: drops a task still listed and emits `task_finished` with its JSON. */
  taskFinished(task: TaskHandle): void
  queuedEmbedMetadata(): unknown
  /** Legacy `new Task()` + `task.setData(...)`: not listed, no event (AbMerge/AudioMetadata queue it first). */
  createTask(action: string, title: TaskString, description: TaskString | null, showSuccess: boolean, data?: Record<string, unknown>): TaskHandle
  /** Legacy `TaskManager.addTask`: list it, emit `task_started` with `toJSON()` to every authed client. */
  addTask(task: TaskHandle): void
  /** Legacy `TaskManager.createAndEmitFailedTask`: never listed; emits `task_started` with the failed task's JSON. */
  createAndEmitFailedTask(action: string, title: TaskString, description: TaskString | null, error: TaskString): TaskHandle
  /** MT registers `AudioMetadataManager.getQueuedTaskData`; until then `queuedEmbedMetadata()` answers `[]`. */
  useQueuedEmbedMetadata(fn: () => unknown): void
}

/** Legacy `Watcher.pendingFileUpdates` entry (`Watcher.js:310-316`), keys in this order. */
export interface PendingFileUpdate {
  path: string
  relPath: string
  folderId: string
  libraryId: string
  type: 'added' | 'deleted' | 'renamed'
}

/** Legacy `LibraryScanner` / `LibraryItemScanner`. */
export interface LibraryScanPort {
  /** Resolves when the scan has finished (legacy `await LibraryScanner.scan(...)`, `LibraryController.js:1276`): the route answers 200 first, then awaits it and recounts the library's issues. */
  scan(library: LibraryWithFolders, forceRescan: boolean): Promise<void>
  isScanning(libraryId: string): boolean
  scanLibraryItem(libraryItemId: string): Promise<number>
  /** True while a `scanLibraryItem` runs or waits (P3-R25). It has no task, as in legacy, so a restore has to ask. */
  isScanningLibraryItem(): boolean
  /** Runs `run` when no scan is at the item, and holds scans of it back until it has ended: a file and its row then appear at once for a scan. No legacy equivalent. */
  withLibraryItem<T>(libraryItemId: string, run: () => Promise<T>): Promise<T>
  /** `LibraryScanner.librariesScanning.push(libraryId)`: a match-all (`Scanner.matchLibraryItems`) marks its library as scanning. */
  addScanning(libraryId: string): void
  /** `LibraryScanner.cancelLibraryScan[libraryId]`: the user canceled the library's scan or match-all. */
  isScanCanceled(libraryId: string): boolean
  /** `delete LibraryScanner.cancelLibraryScan[libraryId]`, then drop the library from `librariesScanning` (`Scanner.js:568-569`). */
  removeScanning(libraryId: string): void
  /** Legacy `LibraryScanner.setCancelLibraryScan` (socket `cancel_scan`, `Server.js:163`). */
  setCancelLibraryScan(libraryId: string): void
  /** Legacy `LibraryScanner.scanFilesChanged(pendingFileUpdates, pendingTask)` (the watcher's batch, `Server.js:217`). Finishes the task. */
  scanFilesChanged(updates: PendingFileUpdate[], task: TaskHandle): Promise<void>
}

/** Legacy `Watcher`. */
export interface WatcherPort {
  addLibrary(l: LibraryWithFolders): void
  updateLibrary(l: LibraryWithFolders): void
  removeLibrary(l: LibraryWithFolders): void
  onFileAdded(libraryId: string, path: string): void
  onFileRemoved(libraryId: string, path: string): void
  onFileRename(libraryId: string, oldPath: string, newPath: string): void
  /** Legacy `Watcher.js:356-420`. */
  addIgnoreDir(path: string): void
  removeIgnoreDir(path: string): void
  /** `Watcher.ignoreFilePathsDownloading.add(path)` / `.delete(path)` (`PodcastManager.js:116,181`). */
  ignoreDownloadingPath(path: string): void
  unignoreDownloadingPath(path: string): void
  checkShouldIgnoreFilePath(path: string): boolean
}

/** Legacy `CronManager` (`checkUpdatePodcastCron` takes the library item, `CronManager.js:231`). */
export interface CronPort {
  updateLibraryScanCron(l: LibraryWithFolders): void
  removeCronForLibrary(l: LibraryWithFolders): void
  checkUpdatePodcastCron(item: LibraryItemExpanded): void
  updateBackupCronSchedule(): void
  /** Stops every library scan and podcast cron and schedules them again from the DB (legacy `init` minus the nightly cron and the start-up cleanup), so crons of libraries and podcasts that no longer exist are dropped and the ones that exist run. No legacy equivalent: legacy kept its crons until restart (P3-R20). */
  reload(): Promise<void>
}

/** Legacy `PodcastEpisodeDownload.toJSONForClient()`, keys in that order. */
export interface EpisodeDownloadJSON {
  id: string
  episodeDisplayTitle: string | null
  url: string
  libraryItemId: string
  libraryId: string | null
  isFinished: boolean
  failed: boolean
  appendRandomId: boolean
  startedAt: number | null
  createdAt: number
  finishedAt: number | null
  podcastTitle: string | null
  podcastExplicit: boolean
  season: string | null
  episode: string | null
  episodeType: string
  publishedAt: number | null
  guid: string | null
}

/** Legacy `PodcastManager.getDownloadQueueDetails` (`:509`); `currentDownload` is `undefined` (dropped by JSON) when none matches. */
export interface DownloadQueueDetails {
  currentDownload: EpisodeDownloadJSON | undefined
  queue: EpisodeDownloadJSON[]
}

/**
 * Legacy `PodcastManager` (`downloadPodcastEpisodes`, `:60`; `createPodcastsFromFeedUrls`, `:526`, whose cron manager is Plan 3's own).
 * Reads answer `toJSONForClient()` objects, the form every legacy caller sends.
 */
export interface PodcastDownloadPort {
  /** The library's downloads of the podcasts that `user` may access (P3-R26; legacy answers all of them). */
  getDownloadQueueDetails(libraryId: string, user: AuthedUser): DownloadQueueDetails
  /** `getEpisodeDownloadsInQueue(libraryItemId)` (`:36`): the item's queued downloads (A2 `?include=downloads`, A6 `/podcasts/:id/downloads`). */
  getEpisodeDownloadsInQueue(libraryItemId: string): EpisodeDownloadJSON[]
  /** `podcastManager.currentDownload` (A2 compares its `libraryItemId`), or null when nothing is downloading. */
  currentDownload(): EpisodeDownloadJSON | null
  downloadEpisodes(item: LibraryItemExpanded, episodes: unknown[], isAutoDownload?: boolean): void
  clearDownloadQueue(libraryItemId?: string): void
  createPodcastsFromFeedUrls(urls: string[], folder: LibraryFolderRow, autoDownloadEpisodes: boolean): void
  /** Legacy `PodcastManager.runEpisodeCheck(libraryItem)` (cron, `CronManager.js:204`): resolves whether to keep auto-downloading. */
  runEpisodeCheck(item: LibraryItemExpanded): Promise<boolean>
}

/** A live HLS transcode (legacy `Stream`). */
export interface StreamHandle {
  id: string
  isResetting: boolean
  clientPlaylistUri: string
  checkSegmentNumberRequest(n: number): Promise<number | null>
}

/** Legacy `PlaybackSessionManager` stream half and `Stream`. */
export interface TranscodePort {
  openStream(session: OpenPlaybackSession, startTime: number): Promise<StreamHandle>
  getStream(id: string): StreamHandle | null
  closeStream(id: string): Promise<void>
}

/** Legacy `AbMergeManager`, `AudioMetadataManager`, `prober` and `ffmpegHelpers` metadata object. */
export interface MediaToolsPort {
  encodeM4b(user: AuthedUser, item: LibraryItemExpanded, options: Record<string, unknown>): void
  cancelEncode(libraryItemId: string): Promise<void>
  isEncoding(libraryItemId: string): boolean
  embedMetadata(user: AuthedUser, items: LibraryItemExpanded[], options: Record<string, unknown>): void
  isEmbedding(libraryItemId: string): boolean
  ffprobe(path: string): Promise<unknown>
  metadataObject(item: LibraryItemExpanded): Promise<unknown>
}

/** Legacy `BackupManager`. `list()` and the `value` of `create`/`upload` are `backups.map((b) => b.toJSON())`. */
export interface BackupPort {
  list(): unknown[]
  backupPath(): string
  backupPathEnvSet(): boolean
  /** `requestCreateBackup(res)`: `{ backups }` JSON, or `sendStatus(500)`. */
  create(): Promise<PortResult<unknown[]>>
  /** `removeBackup(backup)`: never fails (legacy logs the error). */
  remove(id: string): Promise<void>
  filePath(id: string): string | null
  /**
   * `requestApplyBackup(apiCacheManager, backup, res)`: `sendStatus(200)`, or 500 with legacy's text. After a successful apply legacy
   * also emits `backup_applied` to every client, which makes browsers refresh (`SocketAuthority.emitter('backup_applied')`,
   * `BackupManager.js:266`); keep it. After a partial restore the event skips `userId`, who asked: a refresh would hide the message.
   */
  apply(id: string, userId: string): Promise<PortResult>
  /** `uploadBackup(req, res)`: `{ backups }` JSON, or 400/500 with legacy's text. */
  upload(file: UploadedFile): Promise<PortResult<unknown[]>>
  /** `reload()` after `PATCH /backups/path` saved the new path (the route validates and saves it, `BackupController.updatePath`). */
  updatePath(path: string): Promise<void>
  /** Legacy `BackupManager.updateCronSchedule()`: reschedules from `serverSettings.backupSchedule` (WC's `CronPort.updateBackupCronSchedule` calls it). */
  updateCronSchedule(): void
}

/** Legacy `NotificationManager`. */
export interface NotificationPort {
  /** `triggerNotification('onTest', { version: 'v<version>' }, fail)`; `fail` is `req.query.fail === '1'` (`NotificationController.js:68`). */
  fireTestEvent(fail: boolean): Promise<void>
  sendTestNotification(notification: Notification): Promise<boolean>
  /** Legacy `NotificationManager.js:22-140`; all fire-and-forget like legacy. */
  onPodcastEpisodeDownloaded(item: LibraryItemExpanded, episode: PodcastEpisodeRow): Promise<void>
  onBackupCompleted(backup: { createdAt: number; fullPath: string; fileSize: number }, totalBackupCount: number, removedOldest: boolean): Promise<void>
  onBackupFailed(errorMsg: string): Promise<void>
  onRSSFeedFailed(feedUrl: string, numFailed: number, title: string): Promise<void>
  onRSSFeedDisabled(feedUrl: string, numFailed: number, title: string): Promise<void>
}

/** Legacy `EmailManager`: both answer 200 (`sendStatus`) on success, 400 with legacy's text otherwise. */
export interface EmailPort {
  sendTest(): Promise<PortResult>
  sendEBookToDevice(ebookPath: string, device: EreaderDevice): Promise<PortResult>
}

export interface Plan3Ports {
  realtime: RealtimePort
  tasks: TaskPort
  scan: LibraryScanPort
  watcher: WatcherPort
  cron: CronPort
  podcastDownloads: PodcastDownloadPort
  transcode: TranscodePort
  mediaTools: MediaToolsPort
  backups: BackupPort
  notifications: NotificationPort
  email: EmailPort
}

/** Rejection of a port method whose result legacy awaits before answering; `app.onError` turns it into the 500 page. */
export class PortNotReadyError extends Error {
  constructor(port: keyof Plan3Ports, method: string) {
    super(`${port}.${method} is not available until Plan 3`)
    this.name = 'PortNotReadyError'
  }
}
