import type { Notification, NotificationSettings } from '../../db/json-types'
import { logger } from '../../lib/logger'
import { SERVER_VERSION } from '../../version'
import type { SettingsService } from '../settings'

/** Legacy `utils/notifications.js` `notificationData`: the events a notification can be set for (`GET /notificationdata`). */
export const notificationData = {
  events: [
    {
      name: 'onPodcastEpisodeDownloaded',
      requiresLibrary: true,
      libraryMediaType: 'podcast',
      description: 'Triggered when a podcast episode is auto-downloaded',
      descriptionKey: 'NotificationOnEpisodeDownloadedDescription',
      variables: ['libraryItemId', 'libraryId', 'podcastTitle', 'podcastAuthor', 'podcastDescription', 'podcastGenres', 'episodeTitle', 'episodeSubtitle', 'episodeDescription', 'libraryName', 'episodeId', 'mediaTags'],
      defaults: {
        title: 'New {{podcastTitle}} Episode!',
        body: '{{episodeTitle}} has been added to {{libraryName}} library.'
      },
      testData: {
        libraryItemId: 'li_notification_test',
        libraryId: 'lib_test',
        libraryName: 'Podcasts',
        mediaTags: 'TestTag1, TestTag2',
        podcastTitle: 'Abs Test Podcast',
        podcastAuthor: 'Audiobookshelf',
        podcastDescription: 'Description of the Abs Test Podcast belongs here.',
        podcastGenres: 'TestGenre1, TestGenre2',
        episodeId: 'ep_notification_test',
        episodeTitle: 'Successful Test Episode',
        episodeSubtitle: 'Episode Subtitle',
        episodeDescription: 'Some description of the podcast episode.'
      }
    },
    {
      name: 'onBackupCompleted',
      requiresLibrary: false,
      description: 'Triggered when a backup is completed',
      descriptionKey: 'NotificationOnBackupCompletedDescription',
      variables: ['completionTime', 'backupPath', 'backupSize', 'backupCount', 'removedOldest'],
      defaults: {
        title: 'Backup Completed',
        body: 'Backup has been completed successfully.\n\nPath: {{backupPath}}\nSize: {{backupSize}} bytes\nCount: {{backupCount}}\nRemoved Oldest: {{removedOldest}}'
      },
      testData: {
        completionTime: '12:00 AM',
        backupPath: 'path/to/backup',
        backupSize: '1.23 MB',
        backupCount: '1',
        removedOldest: 'false'
      }
    },
    {
      name: 'onBackupFailed',
      requiresLibrary: false,
      description: 'Triggered when a backup fails',
      descriptionKey: 'NotificationOnBackupFailedDescription',
      variables: ['errorMsg'],
      defaults: {
        title: 'Backup Failed',
        body: 'Backup failed, check ABS logs for more information.\nError message: {{errorMsg}}'
      },
      testData: {
        errorMsg: 'Example error message'
      }
    },
    {
      name: 'onRSSFeedFailed',
      requiresLibrary: true,
      description: 'Triggered when the RSS feed request fails for an automatic episode download',
      descriptionKey: 'NotificationOnRSSFeedFailedDescription',
      variables: ['feedUrl', 'numFailed', 'title'],
      defaults: {
        title: 'RSS Feed Request Failed',
        body: 'Failed to request RSS feed for {{title}}.\nFeed URL: {{feedUrl}}\nNumber of failed attempts: {{numFailed}}'
      },
      testData: {
        title: 'Test RSS Feed',
        feedUrl: 'https://example.com/rss',
        numFailed: 3
      }
    },
    {
      name: 'onRSSFeedDisabled',
      requiresLibrary: true,
      description: 'Triggered when automatic episode downloads are disabled due to too many failed attempts',
      descriptionKey: 'NotificationOnRSSFeedDisabledDescription',
      variables: ['feedUrl', 'numFailed', 'title'],
      defaults: {
        title: 'Podcast Episode Download Schedule Disabled',
        body: 'Automatic episode downloads for {{title}} have been disabled due to too many failed RSS feed requests.\nFeed URL: {{feedUrl}}\nNumber of failed attempts: {{numFailed}}'
      },
      testData: {
        title: 'Test RSS Feed',
        feedUrl: 'https://example.com/rss',
        numFailed: 5
      }
    },
    {
      name: 'onTest',
      requiresLibrary: false,
      description: 'Event for testing the notification system',
      descriptionKey: 'NotificationOnTestDescription',
      variables: ['version'],
      defaults: {
        title: 'Test Notification on Abs {{version}}',
        body: 'Test notification body for abs {{version}}.'
      },
      testData: {
        version: 'v' + SERVER_VERSION
      }
    }
  ]
}

/** Legacy `isNullOrNaN` (`utils/index.js:53`): global `isNaN` coerces with `Number`. */
const isNullOrNaN = (n: unknown) => n === null || Number.isNaN(Number(n))

type Payload = Record<string, any>

/**
 * Legacy `NotificationSettings` / `Notification` writes (`NotificationController`). Each call reads the stored row, changes it
 * as legacy changes its in-memory object, saves it when legacy does, and returns that object for the response.
 * The Apprise URL is stored as given, without an SSRF check, as legacy (`NotificationManager.js:224` posts to it unguarded).
 */
export class NotificationsService {
  constructor(private readonly deps: { settings: SettingsService }) {}

  get(): Promise<NotificationSettings> {
    return this.deps.settings.getNotificationSettings()
  }

  /** Legacy `NotificationSettings.update`, then `Database.updateSetting` when something changed. */
  async update(payload: Payload): Promise<void> {
    const s = await this.get()
    let hasUpdates = false
    if (payload.appriseApiUrl !== s.appriseApiUrl) {
      s.appriseApiUrl = payload.appriseApiUrl || null
      hasUpdates = true
    }
    const maxFailedAttempts = isNullOrNaN(payload.maxFailedAttempts) ? 5 : Number(payload.maxFailedAttempts)
    if (maxFailedAttempts !== s.maxFailedAttempts) {
      s.maxFailedAttempts = maxFailedAttempts
      hasUpdates = true
    }
    const maxNotificationQueue = isNullOrNaN(payload.maxNotificationQueue) ? 20 : Number(payload.maxNotificationQueue)
    if (maxNotificationQueue !== s.maxNotificationQueue) {
      s.maxNotificationQueue = maxNotificationQueue
      hasUpdates = true
    }
    if (hasUpdates) await this.deps.settings.saveNotificationSettings(s)
  }

  /**
   * Legacy `NotificationSettings.createNotification` (`new Notification()` + `setData`). Null where legacy throws: an event
   * name with `urls` null or missing (`payload.urls.length`); nothing is saved then.
   */
  async create(payload: Payload): Promise<NotificationSettings | null> {
    const s = await this.get()
    if (!payload.eventName) return s
    if (payload.urls === null || payload.urls === undefined) return null
    if (!payload.urls.length) return s
    // Key order of `Notification.toJSON()`; templates may stay undefined (legacy's JSON then leaves them out).
    s.notifications.push({
      id: crypto.randomUUID(),
      libraryId: payload.libraryId || null,
      eventName: payload.eventName,
      urls: payload.urls,
      titleTemplate: payload.titleTemplate,
      bodyTemplate: payload.bodyTemplate,
      enabled: !!payload.enabled,
      type: payload.type || null,
      lastFiredAt: null,
      lastAttemptFailed: false,
      numConsecutiveFailedAttempts: 0,
      numTimesFired: 0,
      createdAt: Date.now()
    } as Notification)
    await this.deps.settings.saveNotificationSettings(s)
    return s
  }

  /** Legacy `removeNotification`; the route has already found `id`. */
  async remove(id: string): Promise<NotificationSettings> {
    const s = await this.get()
    if (s.notifications.some((n) => n.id === id)) {
      s.notifications = s.notifications.filter((n) => n.id !== id)
      await this.deps.settings.saveNotificationSettings(s)
    }
    return s
  }

  /**
   * Legacy `NotificationSettings.updateNotification` + `Notification.update`: the notification is the one with the body's
   * `id`. Null where legacy throws: `urls` that is not an array, or a stored `urls` that is not one (`.join`).
   */
  async updateNotification(payload: Payload): Promise<NotificationSettings | null> {
    const s = await this.get()
    const n = s.notifications.find((x) => x.id === payload.id) as Payload | undefined
    if (!n) {
      logger.error(`[NotificationSettings] updateNotification: Notification not found ${payload.id}`)
      return s
    }
    if (payload.urls !== undefined && !(Array.isArray(payload.urls) && Array.isArray(n.urls))) return null
    if (!n.enabled && payload.enabled) {
      n.lastFiredAt = null
      n.lastAttemptFailed = false
      n.numConsecutiveFailedAttempts = 0
    }
    let hasUpdated = false
    for (const key of ['libraryId', 'eventName', 'urls', 'titleTemplate', 'bodyTemplate', 'enabled', 'type']) {
      if (payload[key] === undefined) continue
      if (key === 'urls') {
        if (payload.urls.join(',') !== n.urls.join(',')) {
          n.urls = [...payload.urls]
          hasUpdated = true
        }
      } else if (payload[key] !== n[key]) {
        n[key] = payload[key]
        hasUpdated = true
      }
    }
    if (hasUpdated) await this.deps.settings.saveNotificationSettings(s)
    return s
  }
}
