import type { BackgroundService } from '../background'
import type { Notification, NotificationSettings } from '../db/json-types'
import type { PodcastEpisodeRow, PodcastRow } from '../db/schema'
import { logger } from '../lib/logger'
import { outgoingSignal } from '../lib/outgoing'
import type { LibraryItemExpanded, NotificationPort } from '../ports'
import type { PortContext } from '../ports/context'
import { notificationData } from '../services/admin/notifications'
import { SERVER_VERSION } from '../version'

type EventData = Record<string, unknown>

/** `Notification.replaceVariablesInTemplate` (`objects/Notification.js:104-115`): only truthy values replace, first occurrence per match. */
export function replaceVariablesInTemplate(template: string, data: EventData): string {
  let updated = template
  for (const [match, name] of template.matchAll(/{{ ?([a-zA-Z]+) ?}}/gm)) {
    const value = data[name!]
    // A string pattern and a string replacement, as legacy: `$&` and friends in a value are replacement patterns.
    if (value) updated = updated.replace(match, String(value))
  }
  return updated
}

const activeFor = (s: NotificationSettings, eventName: string) => s.notifications.filter((n) => n.eventName === eventName && n.enabled)

/** Legacy `NotificationManager` (`managers/NotificationManager.js`): Apprise posts, one event at a time with `notificationDelay` between. */
export class NotificationService implements NotificationPort, BackgroundService {
  private sendingNotification = false
  private notificationQueue: Array<{ eventName: string; eventData: EventData | undefined }> = []
  private delayTimer: ReturnType<typeof setTimeout> | null = null
  private stopped = false
  private readonly sendTimeoutMs: number

  constructor(
    private readonly ctx: PortContext,
    opts: { sendTimeoutMs?: number } = {}
  ) {
    // Legacy axios `timeout: 6000`.
    this.sendTimeoutMs = opts.sendTimeoutMs ?? 6000
  }

  start(): Promise<void> {
    this.stopped = false
    return Promise.resolve()
  }

  /** Pending sends are dropped, as legacy drops them on exit. */
  stop(): Promise<void> {
    this.stopped = true
    this.notificationQueue = []
    // A send still running keeps `sendingNotification` until it ends (`notificationFinished`), so sends stay one at a time.
    if (this.delayTimer) {
      clearTimeout(this.delayTimer)
      this.delayTimer = null
      this.sendingNotification = false
    }
    return Promise.resolve()
  }

  fireTestEvent(fail: boolean): Promise<void> {
    return this.triggerNotification('onTest', { version: `v${SERVER_VERSION}` }, fail)
  }

  async onPodcastEpisodeDownloaded(item: LibraryItemExpanded, episode: PodcastEpisodeRow): Promise<void> {
    if (!(await this.hasActive('onPodcastEpisodeDownloaded'))) return
    const media = item.media as PodcastRow
    logger.debug(`[NotificationManager] onPodcastEpisodeDownloaded: Episode "${episode.title}" for podcast ${media.title}`)
    const library = item.libraryId
      ? await this.ctx.libraries.findByIdWithFolders(item.libraryId).catch((error) => {
          logger.error(`[NotificationManager] onPodcastEpisodeDownloaded: library ${item.libraryId} cannot be read`, error)
          return null
        })
      : null
    const eventData = {
      libraryItemId: item.id,
      libraryId: item.libraryId,
      libraryName: library?.name || 'Unknown',
      mediaTags: (media.tags || []).join(', '),
      podcastTitle: media.title,
      podcastAuthor: media.author || '',
      podcastDescription: media.description || '',
      podcastGenres: (media.genres || []).join(', '),
      episodeId: episode.id,
      episodeTitle: episode.title,
      episodeSubtitle: episode.subtitle || '',
      episodeDescription: episode.description || ''
    }
    void this.triggerNotification('onPodcastEpisodeDownloaded', eventData)
  }

  async onBackupCompleted(backup: { createdAt: number; fullPath: string; fileSize: number }, totalBackupCount: number, removedOldest: boolean): Promise<void> {
    if (!(await this.hasActive('onBackupCompleted'))) return
    logger.debug(`[NotificationManager] onBackupCompleted: Backup completed`)
    const eventData = {
      completionTime: backup.createdAt,
      backupPath: backup.fullPath,
      backupSize: backup.fileSize,
      backupCount: totalBackupCount || 'Invalid',
      removedOldest: removedOldest || 'false'
    }
    void this.triggerNotification('onBackupCompleted', eventData)
  }

  async onRSSFeedFailed(feedUrl: string, numFailed: number, title: string): Promise<void> {
    if (!(await this.hasActive('onRSSFeedFailed'))) return
    logger.debug(`[NotificationManager] onRSSFeedFailed: RSS feed request failed for ${feedUrl}`)
    void this.triggerNotification('onRSSFeedFailed', { feedUrl, numFailed: numFailed || 0, title: title || 'Unknown Title' })
  }

  async onRSSFeedDisabled(feedUrl: string, numFailed: number, title: string): Promise<void> {
    if (!(await this.hasActive('onRSSFeedDisabled'))) return
    logger.debug(`[NotificationManager] onRSSFeedDisabled: Podcast scheduled episode download disabled due to ${numFailed} failed requests for ${feedUrl}`)
    void this.triggerNotification('onRSSFeedDisabled', { feedUrl, numFailed: numFailed || 0, title: title || 'Unknown Title' })
  }

  async onBackupFailed(errorMsg: string): Promise<void> {
    if (!(await this.hasActive('onBackupFailed'))) return
    logger.debug(`[NotificationManager] onBackupFailed: Backup failed (${errorMsg})`)
    void this.triggerNotification('onBackupFailed', { errorMsg: errorMsg || 'Backup failed' })
  }

  /** Legacy `triggerNotification(eventName, eventData, intentionallyFail)` with the queue (`:151-210`). */
  async triggerNotification(eventName: string, eventData?: EventData, intentionallyFail = false): Promise<void> {
    // Set while this call holds `sendingNotification`: whatever throws, the next event must not wait for a restart.
    let delay: number | undefined
    try {
      const settings = await this.ctx.settings.getNotificationSettings()
      if (!settings.appriseApiUrl) return
      // Will queue the notification if sendingNotification and queue is not full
      if (!this.checkTriggerNotification(eventName, eventData, settings.maxNotificationQueue)) return
      delay = settings.notificationDelay

      const fired = new Map<string, Partial<Notification>>()
      for (const notification of activeFor(settings, eventName)) {
        logger.debug(`[NotificationManager] triggerNotification: Sending ${eventName} notification ${notification.id}`)
        const success = intentionallyFail ? false : await this.sendNotification(notification, eventData)
        // Legacy updates its live objects after the send: the notification as edited meanwhile, the current maxFailedAttempts.
        const live = await this.ctx.settings.getNotificationSettings()
        const base = live.notifications.find((n) => n.id === notification.id) ?? notification
        // `Notification.updateNotificationFired(success)`
        const numConsecutiveFailedAttempts = success ? 0 : base.numConsecutiveFailedAttempts + 1
        const f: Partial<Notification> = { lastFiredAt: Date.now(), lastAttemptFailed: !success, numConsecutiveFailedAttempts, numTimesFired: base.numTimesFired + 1 }
        if (!success) {
          if (numConsecutiveFailedAttempts >= live.maxFailedAttempts) {
            logger.error(`[NotificationManager] triggerNotification: ${notification.eventName}/${notification.id} reached max failed attempts`)
            f.enabled = false
          } else {
            logger.error(`[NotificationManager] triggerNotification: ${notification.eventName}/${notification.id} ${numConsecutiveFailedAttempts} failed attempts`)
          }
        }
        fired.set(notification.id, f)
      }

      // Legacy mutates its one in-memory settings object, so an edit made while the sends ran is kept: read the row again and
      // write back only what firing changed (a notification deleted meanwhile stays deleted).
      const current = await this.ctx.settings.getNotificationSettings()
      for (const n of current.notifications) Object.assign(n, fired.get(n.id))
      await this.ctx.settings.saveNotificationSettings(current)
      this.ctx.ports().realtime.adminEmitter('notifications_updated', current)
      delay = current.notificationDelay
    } catch (error) {
      // Not rethrown: event callers do not wait, and an unhandled rejection ends the process.
      logger.error(`[NotificationManager] triggerNotification: ${eventName} failed`, error)
    } finally {
      if (delay !== undefined) this.notificationFinished(delay)
    }
  }

  async sendTestNotification(notification: Notification): Promise<boolean> {
    const event = notificationData.events.find((e) => e.name === notification.eventName)
    if (!event) {
      logger.error(`[NotificationManager] sendTestNotification: Event not found ${notification.eventName}`)
      return false
    }
    return this.sendNotification(notification, event.testData)
  }

  /** Legacy `isUseable` + `getHasActiveNotificationsForEvent` guard of every `on<Event>` handler. */
  private async hasActive(eventName: string): Promise<boolean> {
    try {
      const settings = await this.ctx.settings.getNotificationSettings()
      if (!settings.appriseApiUrl) return false
      if (activeFor(settings, eventName).length) return true
      logger.debug(`[NotificationManager] ${eventName}: No active notifications`)
    } catch (error) {
      // Not rethrown, as in `triggerNotification`.
      logger.error(`[NotificationManager] ${eventName}: the notification settings cannot be read`, error)
    }
    return false
  }

  /** TRUE if the notification should be triggered now; otherwise queued, or dropped when the queue is full. */
  private checkTriggerNotification(eventName: string, eventData: EventData | undefined, maxNotificationQueue: number): boolean {
    if (this.sendingNotification) {
      if (this.notificationQueue.length >= maxNotificationQueue) {
        logger.warn(`[NotificationManager] Notification queue is full - ignoring event ${eventName}`)
      } else {
        logger.debug(`[NotificationManager] Queueing notification ${eventName} (Queue size: ${this.notificationQueue.length})`)
        this.notificationQueue.push({ eventName, eventData })
      }
      return false
    }
    this.sendingNotification = true
    return true
  }

  /** Delay between events, then run the next notification in the queue. After `stop()` no timer is left behind. */
  private notificationFinished(delay: number): void {
    if (this.stopped) {
      this.sendingNotification = false
      this.notificationQueue = []
      return
    }
    this.delayTimer = setTimeout(() => {
      this.delayTimer = null
      this.sendingNotification = false
      const next = this.notificationQueue.shift()
      if (next) void this.triggerNotification(next.eventName, next.eventData)
    }, delay)
  }

  /** `Notification.getApprisePayload` posted to the Apprise API read at send time, as legacy; any failure (network, timeout, non-2xx, no URL) is false. */
  private async sendNotification(notification: Notification, eventData: EventData = {}): Promise<boolean> {
    const { appriseApiUrl } = await this.ctx.settings.getNotificationSettings()
    const payload = {
      urls: notification.urls,
      title: replaceVariablesInTemplate(notification.titleTemplate, eventData),
      body: replaceVariablesInTemplate(notification.bodyTemplate, eventData)
    }
    try {
      // Deliberately unguarded, as legacy (Plan 2 owner decision 1, services/admin/notifications.ts:122). A private-address guard goes here.
      const res = await fetch(appriseApiUrl ?? '', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload), signal: outgoingSignal(AbortSignal.timeout(this.sendTimeoutMs)) })
      // axios rejects any status outside 2xx with this message.
      if (!res.ok) throw new Error(`Request failed with status code ${res.status}`)
      logger.debug(`[NotificationManager] sendNotification: ${notification.eventName}/${notification.id} response=`, await res.text())
      return true
    } catch (error) {
      logger.error(`[NotificationManager] sendNotification: ${notification.eventName}/${notification.id} error=`, error)
      return false
    }
  }
}
