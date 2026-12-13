import type { AppConfig } from '../config'
import { PortNotReadyError, type Plan3Ports, type TaskHandle } from '../ports'
import type { SettingsService } from '../services/settings'

const nothing = (): void => {}
const notReady = (port: keyof Plan3Ports, method: string) => () => Promise.reject(new PortNotReadyError(port, method))

/**
 * Production ports until Plan 3 replaces each one: fire-and-forget methods do nothing, reads answer what legacy answers at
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
      getUsersOnline: () => []
    },
    tasks: {
      tasksJSON: () => [],
      createAndAddTask: (_action, _title, _description, _showSuccess, data = {}): TaskHandle => ({ data: { ...data }, setFinished: nothing, setFailed: nothing }),
      taskFinished: nothing,
      queuedEmbedMetadata: () => []
    },
    scan: {
      // Nothing runs, so the scan is over at once.
      scan: () => Promise.resolve(),
      isScanning: () => false,
      scanLibraryItem: notReady('scan', 'scanLibraryItem'),
      addScanning: nothing,
      isScanCanceled: () => false,
      removeScanning: nothing
    },
    watcher: {
      addLibrary: nothing,
      updateLibrary: nothing,
      removeLibrary: nothing,
      onFileAdded: nothing,
      onFileRemoved: nothing,
      onFileRename: nothing
    },
    cron: {
      updateLibraryScanCron: nothing,
      removeCronForLibrary: nothing,
      checkUpdatePodcastCron: nothing,
      updateBackupCronSchedule: nothing
    },
    podcastDownloads: {
      // Legacy `{ currentDownload: undefined, queue: [] }`: `currentDownload` is dropped by JSON.
      getDownloadQueueDetails: () => ({ currentDownload: undefined, queue: [] }),
      getEpisodeDownloadsInQueue: () => [],
      currentDownload: () => null,
      downloadEpisodes: nothing,
      clearDownloadQueue: nothing,
      createPodcastsFromFeedUrls: nothing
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
      updatePath: notReady('backups', 'updatePath')
    },
    notifications: {
      fireTestEvent: notReady('notifications', 'fireTestEvent'),
      sendTestNotification: notReady('notifications', 'sendTestNotification')
    },
    email: {
      sendTest: notReady('email', 'sendTest'),
      sendEBookToDevice: notReady('email', 'sendEBookToDevice')
    }
  }
}
