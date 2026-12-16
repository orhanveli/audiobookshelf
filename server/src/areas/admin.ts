import type { BaseDeps } from '../deps'
import { logSinks, type LogSinks } from '../lib/log-sinks'
import { BackupsService } from '../services/admin/backups'
import { DailyLogManager } from '../services/admin/daily-log'
import { EmailsService } from '../services/admin/emails'
import { FilesystemService } from '../services/admin/filesystem'
import { NotificationsService } from '../services/admin/notifications'
import { AdminSettingsService } from '../services/admin/settings'
import { StatsService } from '../services/admin/stats'
import { TagsGenresService } from '../services/admin/tags-genres'
import { ToolsService } from '../services/admin/tools'
import type { AreaBag } from '.'

/** A8 admin (settings, tags/genres, logger, backups, filesystem, notifications, emails, stats, tools, tasks): the services built for this area, reached as `deps.areas.<area>` (owned by the area's worker). */
export interface AdminArea extends AreaBag {
  /** Legacy `MiscController.updateServerSettings` / `updateSortingPrefixes` writes. */
  settings: AdminSettingsService
  /** Legacy `MiscController` tag and genre routes. */
  tagsGenres: TagsGenresService
  /** Legacy `LogManager`: daily log files, crash log, `GET /logger-data`. */
  dailyLogs: DailyLogManager
  /** Admin socket log listeners (Plan 3's `set_log_listener` / `remove_log_listener`). */
  logSinks: LogSinks
  /** Legacy `NotificationController` writes. */
  notifications: NotificationsService
  /** Legacy `EmailController` settings writes. */
  emails: EmailsService
  /** Legacy `StatsController` / `adminStats`. */
  stats: StatsService
  /** Legacy `FileSystemController`. */
  filesystem: FilesystemService
  /** Legacy `BackupController` work outside `BackupManager` (Plan 3's `BackupPort`). */
  backups: BackupsService
  /** Legacy `ToolsController` checks (the work is Plan 3's `MediaToolsPort`). */
  tools: ToolsService
  /** Startup (legacy `Server.js:198`): `dailyLogs.init()`. */
  init(): Promise<void>
}

export function createAdminArea(base: BaseDeps): AdminArea {
  const dailyLogs = new DailyLogManager({ metadataPath: base.config.metadataPath, settings: base.settings })
  // Like legacy `Logger.logManager = new LogManager()` (Server.js:146): lines are buffered until `init`.
  logSinks.useFile((entry) => dailyLogs.logToFile(entry))
  return {
    settings: new AdminSettingsService({ db: base.db, settings: base.settings, ports: base.ports }),
    tagsGenres: new TagsGenresService({ db: base.db, libraryItems: base.libraryItems, filterData: base.filterData, ports: base.ports }),
    dailyLogs,
    logSinks,
    notifications: new NotificationsService({ settings: base.settings }),
    emails: new EmailsService({ settings: base.settings }),
    stats: new StatsService({ sqlite: base.sqlite }),
    filesystem: new FilesystemService({ db: base.db }),
    backups: new BackupsService({ settings: base.settings, ports: base.ports, backupPathOverride: base.config.backupPathOverride }),
    tools: new ToolsService({ libraryItems: base.libraryItems, ports: base.ports }),
    init: () => dailyLogs.init()
  }
}
