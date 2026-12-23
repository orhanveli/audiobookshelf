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
import { noopPorts } from './noop'

/** Production ports and their services. Each area replaces only its own lines (`// <port>: <area> replaces`), keeping the comment lines between them. */
export function createPorts(ctx: PortContext): { ports: Plan3Ports; background: BackgroundServices; sockets: SocketService } {
  const noop = noopPorts(ctx.config, ctx.settings)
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
    // realtime: SH2
    tasks,
    // tasks: SH1
    scan,
    // scan: SC replaces
    watcher,
    // watcher: WC replaces
    cron,
    // cron: WC replaces
    podcastDownloads: downloads,
    // podcastDownloads: PD
    transcode,
    // transcode: MT replaces
    mediaTools,
    // mediaTools: MT replaces
    backups: new BackupService(ctx),
    // backups: BN replaces
    notifications: new NotificationService(ctx),
    // notifications: BN replaces
    email: new EmailService(ctx)
    // email: BN replaces
  }
  const background: BackgroundServices = {
    streams: { start: () => Promise.all([transcode.removeOrphanStreams(), mediaTools.removePartialBackups()]).then(() => {}), stop: idleService.stop },
    // streams: MT replaces
    binaries,
    // binaries: SH3
    backups: ports.backups as BackupService,
    // backups: BN replaces
    cron,
    // cron: WC replaces
    watcher,
    // watcher: WC replaces
    sockets,
    // sockets: SH2
    scan: { start: idleService.start, stop: () => scan.stop() },
    // scan: SC replaces
    downloads,
    // downloads: PD
    mediaTools: { start: idleService.start, stop: () => Promise.all([mediaTools.stop(), transcode.stop()]).then(() => {}) },
    // mediaTools: MT replaces
    notifications: ports.notifications as NotificationService
    // notifications: BN replaces
  }
  return { ports, background, sockets }
}
