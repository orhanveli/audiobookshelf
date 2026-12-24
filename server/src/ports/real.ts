import { type BackgroundServices, idleService } from '../background'
import { BackupService } from '../backups-notify/backup-service'
import { EmailService } from '../backups-notify/email-service'
import { NotificationService } from '../backups-notify/notification-service'
import { FfmpegRunner } from '../media/ffmpeg'
import { MediaToolsService } from '../media-tools/media-tools-service'
import { TranscodeService } from '../media-tools/transcode-service'
import { PodcastDownloadService } from '../podcasts/download-service'
import type { Plan3Ports } from '../ports'
import { SocketService } from '../realtime/socket-service'
import { TaskService } from '../realtime/task-service'
import { ScanService } from '../scanner/scan-service'
import { CronService } from '../watcher-cron/cron-service'
import { WatcherService } from '../watcher-cron/watcher-service'
import type { PortContext } from './context'

/** Production ports and their services. */
export function createPorts(ctx: PortContext): { ports: Plan3Ports; background: BackgroundServices; sockets: SocketService } {
  const sockets = new SocketService(ctx)
  const binaries = new FfmpegRunner(ctx)
  const tasks = new TaskService(ctx)
  const mediaTools = new MediaToolsService(ctx)
  tasks.useQueuedEmbedMetadata(() => mediaTools.queuedTaskData())
  const transcode = new TranscodeService(ctx)
  const downloads = new PodcastDownloadService(ctx)
  const watcher = new WatcherService(ctx)
  const cron = new CronService(ctx)
  const scan = new ScanService(ctx)
  const ports: Plan3Ports = {
    realtime: sockets,
    tasks,
    scan,
    watcher,
    cron,
    podcastDownloads: downloads,
    transcode,
    mediaTools,
    backups: new BackupService(ctx),
    notifications: new NotificationService(ctx),
    email: new EmailService(ctx)
  }
  const background: BackgroundServices = {
    streams: { start: () => Promise.all([transcode.removeOrphanStreams(), mediaTools.removePartialBackups()]).then(() => {}), stop: idleService.stop },
    binaries,
    backups: ports.backups as BackupService,
    cron,
    watcher,
    sockets,
    scan: { start: idleService.start, stop: () => scan.stop() },
    downloads,
    mediaTools: { start: idleService.start, stop: () => Promise.all([mediaTools.stop(), transcode.stop()]).then(() => {}) },
    notifications: ports.notifications as NotificationService
  }
  return { ports, background, sockets }
}
