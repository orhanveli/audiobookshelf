import { type BackgroundServices, idleService } from '../background'
import { BackupService } from '../backups-notify/backup-service'
import { EmailService } from '../backups-notify/email-service'
import { NotificationService } from '../backups-notify/notification-service'
import { FfmpegRunner } from '../media/ffmpeg'
import type { Plan3Ports } from '../ports'
import { SocketService } from '../realtime/socket-service'
import { TaskService } from '../realtime/task-service'
import { CronService } from '../watcher-cron/cron-service'
import { WatcherService } from '../watcher-cron/watcher-service'
import type { PortContext } from './context'
import { noopPorts } from './noop'

/** Production ports and their services. Each area replaces only its own lines (`// <port>: <area> replaces`), keeping the comment lines between them. */
export function createPorts(ctx: PortContext): { ports: Plan3Ports; background: BackgroundServices; sockets: SocketService } {
  const noop = noopPorts(ctx.config, ctx.settings)
  const sockets = new SocketService(ctx)
  const binaries = new FfmpegRunner(ctx)
  const watcher = new WatcherService(ctx)
  const cron = new CronService(ctx)
  const ports: Plan3Ports = {
    realtime: sockets,
    // realtime: SH2
    tasks: new TaskService(ctx),
    // tasks: SH1
    scan: noop.scan,
    // scan: SC replaces
    watcher,
    // watcher: WC replaces
    cron,
    // cron: WC replaces
    podcastDownloads: noop.podcastDownloads,
    // podcastDownloads: PD replaces
    transcode: noop.transcode,
    // transcode: MT replaces
    mediaTools: noop.mediaTools,
    // mediaTools: MT replaces
    backups: new BackupService(ctx),
    // backups: BN replaces
    notifications: new NotificationService(ctx),
    // notifications: BN replaces
    email: new EmailService(ctx)
    // email: BN replaces
  }
  const background: BackgroundServices = {
    streams: idleService,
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
    scan: idleService,
    // scan: SC replaces
    downloads: idleService,
    // downloads: PD replaces
    mediaTools: idleService,
    // mediaTools: MT replaces
    notifications: ports.notifications as NotificationService
    // notifications: BN replaces
  }
  return { ports, background, sockets }
}
