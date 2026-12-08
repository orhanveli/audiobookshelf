// The Plan 3 seam (plan index, "The Plan 3 seam"): Plan 2 handlers reach Socket.IO, the scanner, watcher, cron, task manager,
// podcast downloads, transcoding, ffmpeg tools, backups, notifications and email only through these ports (`deps.ports`).
// Each method is named after the legacy call it replaces. `ports/noop.ts` is the production implementation until Plan 3.
import type { LibraryFolderRow } from './db/schema'
import type { UploadedFile } from './http/upload'
import type { LibraryWithFolders } from './services/libraries'
import type { AuthedUser } from './services/tokens'

export type LibraryItemExpanded = unknown // replaced by S5
export type OpenPlaybackSession = unknown // replaced by S6

/** Legacy `@typedef TaskString` (`objects/Task.js:4-8`): the English text plus the client's i18n key and substitutions. */
export type TaskString = { text: string; key: string; subs?: string[] }

/** Legacy `SocketAuthority` (`SocketAuthority.js:30-150`). */
export interface RealtimePort {
  emitter(event: string, data: unknown, filter?: (user: AuthedUser) => boolean): void
  clientEmitter(userId: string, event: string, data: unknown): void
  adminEmitter(event: string, data: unknown): void
  libraryItemEmitter(event: string, item: LibraryItemExpanded): void
  libraryItemsEmitter(event: string, items: LibraryItemExpanded[]): void
  getUsersOnline(): unknown[]
}

/** A task created through `TaskPort.createAndAddTask` (legacy `Task`). */
export interface TaskHandle {
  setFinished(desc?: TaskString): void
  setFailed(msg: TaskString): void
}

/** Legacy `TaskManager` (and `AudioMetadataManager.getQueuedTaskData` for `queuedEmbedMetadata`). */
export interface TaskPort {
  tasksJSON(): unknown[]
  createAndAddTask(action: string, title: TaskString, description: TaskString | null, showSuccess: boolean, data?: Record<string, unknown>): TaskHandle
  queuedEmbedMetadata(): unknown
}

/** Legacy `LibraryScanner` / `Scanner`. */
export interface LibraryScanPort {
  scan(library: LibraryWithFolders, forceRescan: boolean): void
  isScanning(libraryId: string): boolean
  scanLibraryItem(libraryItemId: string): Promise<number>
}

/** Legacy `Watcher`. */
export interface WatcherPort {
  addLibrary(l: LibraryWithFolders): void
  updateLibrary(l: LibraryWithFolders): void
  removeLibrary(l: LibraryWithFolders): void
  onFileAdded(libraryId: string, path: string): void
  onFileRemoved(libraryId: string, path: string): void
  onFileRename(libraryId: string, oldPath: string, newPath: string): void
}

/** Legacy `CronManager` (`checkUpdatePodcastCron` takes the library item, `CronManager.js:231`). */
export interface CronPort {
  updateLibraryScanCron(l: LibraryWithFolders): void
  removeCronForLibrary(l: LibraryWithFolders): void
  checkUpdatePodcastCron(item: LibraryItemExpanded): void
  updateBackupCronSchedule(): void
}

/** Legacy `PodcastManager` (`downloadPodcastEpisodes`, `:60`; `createPodcastsFromFeedUrls`, `:526`, whose cron manager is Plan 3's own). */
export interface PodcastDownloadPort {
  getDownloadQueueDetails(libraryId?: string): unknown
  downloadEpisodes(item: LibraryItemExpanded, episodes: unknown[], isAutoDownload?: boolean): void
  clearDownloadQueue(libraryItemId?: string): void
  createPodcastsFromFeedUrls(urls: string[], folder: LibraryFolderRow, autoDownloadEpisodes: boolean): void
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

/** Legacy `BackupManager`. */
export interface BackupPort {
  list(): unknown[]
  backupPath(): string
  backupPathEnvSet(): boolean
  create(): Promise<unknown>
  remove(id: string): Promise<void>
  filePath(id: string): string | null
  apply(id: string): Promise<void>
  upload(file: UploadedFile): Promise<unknown>
  updatePath(path: string): Promise<void>
}

/** Legacy `NotificationManager`. */
export interface NotificationPort {
  fireTestEvent(): Promise<void>
  sendTestNotification(notification: unknown): Promise<boolean>
}

/** Legacy `EmailManager`. */
export interface EmailPort {
  sendTest(): Promise<void>
  sendEBookToDevice(ebookPath: string, device: unknown): Promise<void>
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
