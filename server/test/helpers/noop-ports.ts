import type { AppConfig } from '../../src/config'
import type { Plan3Ports } from '../../src/ports'
import { Task } from '../../src/realtime/task-service'
import type { SettingsService } from '../../src/services/settings'

/** Rejection of a port method whose result legacy awaits before answering; `app.onError` turns it into the 500 page. */
export class PortNotReadyError extends Error {
  constructor(port: keyof Plan3Ports, method: string) {
    super(`${port}.${method} has no answer in the no-op ports`)
    this.name = 'PortNotReadyError'
  }
}

const nothing = (): void => {}
const resolved = (): Promise<void> => Promise.resolve()
const notReady = (port: keyof Plan3Ports, method: string) => () => Promise.reject(new PortNotReadyError(port, method))

/**
 * Idle ports, behind `recordingPorts`: fire-and-forget methods do nothing, reads answer what legacy answers at
 * idle (nothing running, nothing queued), and methods whose result legacy awaits before answering reject with `PortNotReadyError`.
 */
export function noopPorts(cfg: AppConfig, settings: SettingsService): Plan3Ports {
  return {
    realtime: {
      emitter: nothing,
      clientEmitter: nothing,
      adminEmitter: nothing,
      libraryItemEmitter: nothing,
      libraryItemsEmitter: nothing,
      getUsersOnline: () => [],
      usersChanged: () => {}
    },
    tasks: {
      tasksJSON: () => [],
      // Tasks are real (id, toJSON) but never listed or emitted.
      createAndAddTask: (action, title, description, showSuccess, data) => new Task(action, title, description, showSuccess, data),
      taskFinished: nothing,
      queuedEmbedMetadata: () => [],
      createTask: (action, title, description, showSuccess, data) => new Task(action, title, description, showSuccess, data),
      addTask: nothing,
      createAndEmitFailedTask: (action, title, description, error) => {
        const task = new Task(action, title, description, false)
        task.setFailed(error)
        return task
      },
      useQueuedEmbedMetadata: nothing
    },
    scan: {
      // Nothing runs, so the scan is over at once.
      scan: () => Promise.resolve(),
      isScanning: () => false,
      scanLibraryItem: notReady('scan', 'scanLibraryItem'),
      isScanningLibraryItem: () => false,
      withLibraryItem: (_libraryItemId, run) => run(),
      addScanning: nothing,
      isScanCanceled: () => false,
      removeScanning: nothing,
      setCancelLibraryScan: nothing,
      // Nothing to scan, so the watcher's batch is over at once.
      scanFilesChanged: (_updates, task) => (task.setFinished(), Promise.resolve())
    },
    watcher: {
      addLibrary: nothing,
      updateLibrary: nothing,
      removeLibrary: nothing,
      onFileAdded: nothing,
      onFileRemoved: nothing,
      onFileRename: nothing,
      addIgnoreDir: nothing,
      removeIgnoreDir: nothing,
      ignoreDownloadingPath: nothing,
      unignoreDownloadingPath: nothing,
      checkShouldIgnoreFilePath: () => false
    },
    cron: {
      updateLibraryScanCron: nothing,
      removeCronForLibrary: nothing,
      checkUpdatePodcastCron: nothing,
      updateBackupCronSchedule: nothing,
      reload: resolved
    },
    podcastDownloads: {
      // Legacy `{ currentDownload: undefined, queue: [] }`: `currentDownload` is dropped by JSON.
      getDownloadQueueDetails: () => ({ currentDownload: undefined, queue: [] }),
      getEpisodeDownloadsInQueue: () => [],
      currentDownload: () => null,
      downloadEpisodes: nothing,
      clearDownloadQueue: nothing,
      createPodcastsFromFeedUrls: nothing,
      runEpisodeCheck: () => Promise.resolve(false)
    },
    transcode: {
      openStream: notReady('transcode', 'openStream'),
      getStream: () => null,
      // No stream is ever open, so there is nothing to close.
      closeStream: () => Promise.resolve()
    },
    mediaTools: {
      encodeM4b: nothing,
      // Only reached for a running encode (`ToolsController.cancelM4bEncode` 404s first), and legacy does not await it.
      cancelEncode: () => Promise.resolve(),
      isEncoding: () => false,
      embedMetadata: nothing,
      isEmbedding: () => false,
      ffprobe: notReady('mediaTools', 'ffprobe'),
      metadataObject: notReady('mediaTools', 'metadataObject')
    },
    backups: {
      list: () => [],
      backupPath: () => settings.serverSettings.backupPath,
      backupPathEnvSet: () => !!cfg.backupPathOverride,
      create: notReady('backups', 'create'),
      remove: notReady('backups', 'remove'),
      filePath: () => null,
      apply: notReady('backups', 'apply'),
      upload: notReady('backups', 'upload'),
      updatePath: notReady('backups', 'updatePath'),
      updateCronSchedule: nothing
    },
    notifications: {
      fireTestEvent: notReady('notifications', 'fireTestEvent'),
      sendTestNotification: notReady('notifications', 'sendTestNotification'),
      onPodcastEpisodeDownloaded: resolved,
      onBackupCompleted: resolved,
      onBackupFailed: resolved,
      onRSSFeedFailed: resolved,
      onRSSFeedDisabled: resolved
    },
    email: {
      sendTest: notReady('email', 'sendTest'),
      sendEBookToDevice: notReady('email', 'sendEBookToDevice')
    }
  }
}
