import { afterEach, expect, spyOn, test } from 'bun:test'
import { NotificationService, replaceVariablesInTemplate } from '../../src/backups-notify/notification-service'
import type { Notification, NotificationSettings } from '../../src/db/json-types'
import type { PodcastEpisodeRow } from '../../src/db/schema'
import type { LibraryItemExpanded } from '../../src/ports'
import type { PortContext } from '../../src/ports/context'
import { SERVER_VERSION } from '../../src/version'
import { BASE, login, logPrefix, logs, makeApp, useTempDir } from '../auth/helpers'
import { recordingPorts } from '../helpers/recording-ports'

useTempDir()

type Received = { body: unknown; contentType: string | null }
const sinks: Array<ReturnType<typeof Bun.serve>> = []
let service: NotificationService | undefined

afterEach(async () => {
  await service?.stop()
  service = undefined
  while (sinks.length) await sinks.pop()!.stop(true)
})

/** The Apprise API: records each post; `answer` decides the response (default 200 `{}`). */
function startSink(answer: (n: number) => Response | Promise<Response> = () => Response.json({})) {
  const received: Received[] = []
  const sink = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: async (req) => {
      received.push({ body: await req.json(), contentType: req.headers.get('content-type') })
      return answer(received.length)
    }
  })
  sinks.push(sink)
  return { url: `http://127.0.0.1:${sink.port}/notify`, received }
}

const notification = (over: Partial<Notification> = {}): Notification => ({
  id: 'n1',
  libraryId: null,
  eventName: 'onTest',
  urls: ['json://a'],
  titleTemplate: 'Hi {{version}}',
  bodyTemplate: '{{ missing }} x',
  enabled: true,
  type: 'info',
  lastFiredAt: null,
  lastAttemptFailed: false,
  numConsecutiveFailedAttempts: 0,
  numTimesFired: 0,
  createdAt: 1,
  ...over
})

async function setup(stored: Partial<NotificationSettings>, opts?: { sendTimeoutMs?: number }) {
  const { ports, calls } = recordingPorts()
  const { deps } = await makeApp({ ports })
  await deps.settings.saveNotificationSettings({ id: 'notification-settings', appriseType: 'api', appriseApiUrl: null, notifications: [], maxFailedAttempts: 5, maxNotificationQueue: 20, notificationDelay: 1000, ...stored })
  const ctx = { ...deps, ports: () => ports, deps: () => deps } as unknown as PortContext
  service = new NotificationService(ctx, opts)
  const emits = () => calls.filter((c) => c.port === 'realtime')
  return { deps, service, emits, stored: () => deps.settings.getNotificationSettings() }
}

const errorLines = () => logs.error.mock.calls.map((c) => c.slice(1))
const until = async (check: () => boolean, ms = 3000) => {
  const end = Date.now() + ms
  while (!check()) {
    if (Date.now() > end) throw new Error('timed out waiting')
    await Bun.sleep(5)
  }
}

test('replaceVariablesInTemplate: only truthy values replace, first occurrence per match, spaces inside braces allowed', () => {
  expect(replaceVariablesInTemplate('{{a}} {{ a }} {{b}} {{c}} {{a}}', { a: 'A', b: 0, c: 7 })).toBe('A A {{b}} 7 A')
  expect(replaceVariablesInTemplate('{{a}}-{{a}}', { a: 'x' })).toBe('x-x')
  // String.replace with a string pattern: `$&` in a value is a replacement pattern, as in legacy.
  expect(replaceVariablesInTemplate('{{a}}', { a: '[$&]' })).toBe('[{{a}}]')
})

test('no Apprise URL: triggerNotification returns, nothing posted, nothing emitted', async () => {
  const { url, received } = startSink()
  const { service, emits } = await setup({ notifications: [notification({ urls: [url] })] })
  await service.triggerNotification('onTest', { version: 'v1' })
  await service.fireTestEvent(false)
  expect(received).toEqual([])
  expect(emits()).toEqual([])
})

test('posts { urls, title, body } as JSON with templates filled', async () => {
  const { url, received } = startSink()
  const { service } = await setup({ appriseApiUrl: url, notifications: [notification()] })
  await service.fireTestEvent(false)
  expect(received).toEqual([{ body: { urls: ['json://a'], title: `Hi v${SERVER_VERSION}`, body: '{{ missing }} x' }, contentType: 'application/json' }])
})

test('success updates counters and emits notifications_updated', async () => {
  const { url } = startSink()
  const { service, emits, stored } = await setup({ appriseApiUrl: url, notifications: [notification({ numConsecutiveFailedAttempts: 2, lastAttemptFailed: true }), notification({ id: 'other', eventName: 'onBackupFailed' })] })
  const before = Date.now()
  await service.fireTestEvent(false)
  const after = await stored()
  expect(after.notifications[0]).toMatchObject({ numTimesFired: 1, lastAttemptFailed: false, numConsecutiveFailedAttempts: 0 })
  expect(after.notifications[0]!.lastFiredAt!).toBeGreaterThanOrEqual(before)
  expect(after.notifications[1]).toEqual(notification({ id: 'other', eventName: 'onBackupFailed' }))
  expect(emits()).toEqual([{ port: 'realtime', method: 'adminEmitter', args: ['notifications_updated', after] }])
})

test('fail=1 counts a failure without posting', async () => {
  const { url, received } = startSink()
  const { service, stored, emits } = await setup({ appriseApiUrl: url, notifications: [notification()] })
  await service.fireTestEvent(true)
  expect(received).toEqual([])
  expect((await stored()).notifications[0]).toMatchObject({ numTimesFired: 1, lastAttemptFailed: true, numConsecutiveFailedAttempts: 1, enabled: true })
  expect(errorLines()).toEqual([['[NotificationManager] triggerNotification: onTest/n1 1 failed attempts']])
  expect(logs.error.mock.calls[0]![0]).toEqual(logPrefix('ERROR'))
  expect(emits()).toHaveLength(1)
})

test('disabled after maxFailedAttempts', async () => {
  const { url } = startSink(() => new Response('no', { status: 500 }))
  const { service, stored } = await setup({ appriseApiUrl: url, notificationDelay: 5, notifications: [notification()] })
  for (let i = 1; i <= 5; i++) {
    await service.fireTestEvent(false)
    await Bun.sleep(30) // past notificationDelay, so the next trigger is not queued
  }
  expect((await stored()).notifications[0]).toMatchObject({ enabled: false, numConsecutiveFailedAttempts: 5, numTimesFired: 5, lastAttemptFailed: true })
  const lines = errorLines().filter(([m]) => String(m).startsWith('[NotificationManager] triggerNotification'))
  expect(lines.map(([m]) => m)).toEqual([1, 2, 3, 4].map((n) => `[NotificationManager] triggerNotification: onTest/n1 ${n} failed attempts`).concat('[NotificationManager] triggerNotification: onTest/n1 reached max failed attempts'))
  expect(errorLines().filter(([m]) => m === '[NotificationManager] sendNotification: onTest/n1 error=')).toHaveLength(5)
})

test('queue caps at maxNotificationQueue', async () => {
  let release!: () => void
  const gate = new Promise<void>((r) => (release = r))
  const times: number[] = []
  const { url, received } = startSink(async (n) => {
    times.push(Date.now())
    if (n === 1) await gate
    return Response.json({})
  })
  const { service } = await setup({ appriseApiUrl: url, maxNotificationQueue: 2, notificationDelay: 60, notifications: [notification({ titleTemplate: 'N {{n}}', bodyTemplate: 'b' })] })
  const first = service.triggerNotification('onTest', { n: 1 })
  await until(() => received.length === 1)
  await Promise.all([2, 3, 4].map((n) => service.triggerNotification('onTest', { n })))
  expect(logs.warn.mock.calls.map((c) => c.slice(1))).toEqual([['[NotificationManager] Notification queue is full - ignoring event onTest']])
  release()
  await first
  await until(() => received.length === 3)
  await Bun.sleep(150)
  expect(received.map((r) => (r.body as { title: string }).title)).toEqual(['N 1', 'N 2', 'N 3'])
  expect(times[2]! - times[1]!).toBeGreaterThanOrEqual(55)
})

test('send times out after 6 s (injected timeout): failure counted', async () => {
  const { url } = startSink(() => new Promise<Response>(() => {}))
  const { service, stored } = await setup({ appriseApiUrl: url, notifications: [notification()] }, { sendTimeoutMs: 50 })
  const started = Date.now()
  await service.fireTestEvent(false)
  expect(Date.now() - started).toBeLessThan(2000)
  expect((await stored()).notifications[0]).toMatchObject({ lastAttemptFailed: true, numConsecutiveFailedAttempts: 1 })
  expect(errorLines().map(([m]) => m)).toContain('[NotificationManager] sendNotification: onTest/n1 error=')
})

test("sendTestNotification uses the event's testData; unknown event → false with legacy's error line", async () => {
  const { url, received } = startSink()
  const { service, stored } = await setup({ appriseApiUrl: url })
  const n = notification({ eventName: 'onRSSFeedFailed', titleTemplate: '{{title}}', bodyTemplate: '{{feedUrl}} {{numFailed}}' })
  expect(await service.sendTestNotification(n)).toBe(true)
  expect(received.map((r) => r.body)).toEqual([{ urls: ['json://a'], title: 'Test RSS Feed', body: 'https://example.com/rss 3' }])
  expect((await stored()).notifications).toEqual([])
  expect(await service.sendTestNotification(notification({ eventName: 'onNope' }))).toBe(false)
  expect(errorLines()).toEqual([['[NotificationManager] sendTestNotification: Event not found onNope']])
})

test('sendTestNotification: a failing Apprise answer is false', async () => {
  const { url } = startSink(() => new Response('no', { status: 500 }))
  const { service } = await setup({ appriseApiUrl: url })
  expect(await service.sendTestNotification(notification())).toBe(false)
})

test('onBackupCompleted event data; nothing triggered without Apprise URL or active notification', async () => {
  const { service, deps } = await setup({ appriseApiUrl: 'http://127.0.0.1:1/x', notifications: [notification({ eventName: 'onBackupCompleted' })] })
  const trigger = spyOn(service, 'triggerNotification').mockResolvedValue(undefined)
  await service.onBackupCompleted({ createdAt: 5, fullPath: '/b/x.audiobookshelf', fileSize: 10 }, 3, false)
  await service.onBackupCompleted({ createdAt: 5, fullPath: '/b/x.audiobookshelf', fileSize: 10 }, 0, true)
  expect(trigger.mock.calls).toEqual([
    ['onBackupCompleted', { completionTime: 5, backupPath: '/b/x.audiobookshelf', backupSize: 10, backupCount: 3, removedOldest: 'false' }],
    ['onBackupCompleted', { completionTime: 5, backupPath: '/b/x.audiobookshelf', backupSize: 10, backupCount: 'Invalid', removedOldest: true }]
  ])
  expect(Object.keys(trigger.mock.calls[0]![1]!)).toEqual(['completionTime', 'backupPath', 'backupSize', 'backupCount', 'removedOldest'])
  trigger.mockClear()
  await service.onBackupFailed('boom')
  await service.onRSSFeedFailed('u', 1, 't')
  await service.onRSSFeedDisabled('u', 1, 't')
  expect(trigger.mock.calls).toEqual([])
  await deps.settings.saveNotificationSettings({ ...(await deps.settings.getNotificationSettings()), notifications: [notification({ eventName: 'onBackupFailed' }), notification({ id: 'n2', eventName: 'onRSSFeedFailed' }), notification({ id: 'n3', eventName: 'onRSSFeedDisabled' })] })
  await service.onBackupFailed('')
  await service.onRSSFeedFailed('u', 0, '')
  await service.onRSSFeedDisabled('u', 4, 'T')
  expect(trigger.mock.calls).toEqual([
    ['onBackupFailed', { errorMsg: 'Backup failed' }],
    ['onRSSFeedFailed', { feedUrl: 'u', numFailed: 0, title: 'Unknown Title' }],
    ['onRSSFeedDisabled', { feedUrl: 'u', numFailed: 4, title: 'T' }]
  ])
  trigger.mockClear()
  await deps.settings.saveNotificationSettings({ ...(await deps.settings.getNotificationSettings()), appriseApiUrl: null })
  await service.onBackupFailed('x')
  expect(trigger.mock.calls).toEqual([])
})

test("onPodcastEpisodeDownloaded event data in legacy's key order; libraryName 'Unknown' for a missing library", async () => {
  const { service, deps } = await setup({ appriseApiUrl: 'http://127.0.0.1:1/x', notifications: [notification({ eventName: 'onPodcastEpisodeDownloaded' })] })
  const trigger = spyOn(service, 'triggerNotification').mockResolvedValue(undefined)
  const [library] = await deps.libraries.getAllWithFolders()
  const item = (libraryId: string) => ({ id: 'li1', libraryId, media: { title: 'Pod', author: null, description: null, tags: ['a', 'b'], genres: null, podcastEpisodes: [] } }) as unknown as LibraryItemExpanded
  const episode = { id: 'ep1', title: 'Ep', subtitle: null, description: 'D' } as unknown as PodcastEpisodeRow
  await service.onPodcastEpisodeDownloaded(item(library!.id), episode)
  await service.onPodcastEpisodeDownloaded(item('missing'), episode)
  await service.onPodcastEpisodeDownloaded(item(null as unknown as string), episode)
  const data = { libraryItemId: 'li1', libraryId: library!.id, libraryName: library!.name, mediaTags: 'a, b', podcastTitle: 'Pod', podcastAuthor: '', podcastDescription: '', podcastGenres: '', episodeId: 'ep1', episodeTitle: 'Ep', episodeSubtitle: '', episodeDescription: 'D' }
  expect(trigger.mock.calls).toEqual([
    ['onPodcastEpisodeDownloaded', data],
    ['onPodcastEpisodeDownloaded', { ...data, libraryId: 'missing', libraryName: 'Unknown' }],
    ['onPodcastEpisodeDownloaded', { ...data, libraryId: null, libraryName: 'Unknown' }]
  ])
  expect(Object.keys(trigger.mock.calls[0]![1]!)).toEqual(Object.keys(data))
})

test('stop clears the pending delay timer and drops the queue (no send after stop)', async () => {
  let release!: () => void
  const gate = new Promise<void>((r) => (release = r))
  const { url, received } = startSink(async (n) => {
    if (n === 1) await gate
    return Response.json({})
  })
  const { service } = await setup({ appriseApiUrl: url, notificationDelay: 30, notifications: [notification()] })
  const first = service.fireTestEvent(false)
  await until(() => received.length === 1)
  await service.fireTestEvent(false) // queued
  release()
  await first
  await service.stop()
  await Bun.sleep(100)
  expect(received).toHaveLength(1)
  // After stop the service is idle again: a new trigger sends at once.
  await service.fireTestEvent(false)
  expect(received).toHaveLength(2)
})

test('a notification edited while a send runs keeps the edit; only the fired fields are written back', async () => {
  let release!: () => void
  const gate = new Promise<void>((r) => (release = r))
  const { url, received } = startSink(async () => {
    await gate
    return Response.json({})
  })
  const { service, deps, stored } = await setup({ appriseApiUrl: url, notifications: [notification(), notification({ id: 'gone' })] })
  const sending = service.fireTestEvent(false)
  await until(() => received.length >= 1)
  const s = await stored()
  s.notifications = [{ ...s.notifications[0]!, titleTemplate: 'edited' }]
  await deps.settings.saveNotificationSettings(s)
  release()
  await sending
  const after = await stored()
  expect(after.notifications).toHaveLength(1)
  expect(after.notifications[0]).toMatchObject({ id: 'n1', titleTemplate: 'edited', numTimesFired: 1 })
})

/** A sink whose first `n` answers wait until `release()`. */
function gatedSink(status = 200) {
  let release!: () => void
  const gate = new Promise<void>((r) => (release = r))
  let inFlight = 0
  let maxInFlight = 0
  const sink = startSink(async () => {
    maxInFlight = Math.max(maxInFlight, ++inFlight)
    await gate
    inFlight--
    return status === 200 ? Response.json({}) : new Response('no', { status })
  })
  return { ...sink, release, maxInFlight: () => maxInFlight }
}

test('maxFailedAttempts is read after each send, as legacy reads it live (lowered mid-send: disabled)', async () => {
  const { url, received, release } = gatedSink(500)
  const { service, deps, stored } = await setup({ appriseApiUrl: url, notifications: [notification({ numConsecutiveFailedAttempts: 2 })] })
  const sending = service.fireTestEvent(false)
  await until(() => received.length === 1)
  await deps.settings.saveNotificationSettings({ ...(await stored()), maxFailedAttempts: 3 })
  release()
  await sending
  expect((await stored()).notifications[0]).toMatchObject({ enabled: false, numConsecutiveFailedAttempts: 3 })
  expect(errorLines().map(([m]) => m)).toContain('[NotificationManager] triggerNotification: onTest/n1 reached max failed attempts')
})

test('the Apprise URL is read at each send, as legacy (changed between two notifications of one event)', async () => {
  const first = gatedSink()
  const second = startSink()
  const { service, deps, stored } = await setup({ appriseApiUrl: first.url, notifications: [notification(), notification({ id: 'n2' })] })
  const sending = service.fireTestEvent(false)
  await until(() => first.received.length === 1)
  await deps.settings.saveNotificationSettings({ ...(await stored()), appriseApiUrl: second.url })
  first.release()
  await sending
  expect([first.received.length, second.received.length]).toEqual([1, 1])
})

test('stop() during a send keeps one send at a time: a trigger meanwhile is not posted concurrently', async () => {
  const { url, received, release, maxInFlight } = gatedSink()
  const { service } = await setup({ appriseApiUrl: url, notificationDelay: 10, notifications: [notification()] })
  const sending = service.fireTestEvent(false)
  await until(() => received.length === 1)
  await service.stop()
  const meanwhile = service.fireTestEvent(false)
  await Bun.sleep(50)
  release()
  await Promise.all([sending, meanwhile])
  await Bun.sleep(50)
  expect(maxInFlight()).toBe(1)
  expect(received).toHaveLength(1)
})

test('GET /api/notifications/test answers only after the event was sent and saved (legacy awaits triggerNotification, NotificationController.js:68)', async () => {
  const { url, received, release } = gatedSink()
  const { app, deps } = await makeApp()
  await deps.settings.saveNotificationSettings({ ...(await deps.settings.getNotificationSettings()), appriseApiUrl: url, notifications: [notification()] })
  const { user } = (await (await login(app, 'admin')).json()) as { user: { accessToken: string } }
  let answered = false
  const res = Promise.resolve(app.request(`${BASE}/api/notifications/test`, { headers: { authorization: `Bearer ${user.accessToken}` } })).then((r) => {
    answered = true
    return r
  })
  await until(() => received.length === 1)
  await Bun.sleep(50)
  expect(answered).toBe(false)
  release()
  expect((await res).status).toBe(200)
  expect((await deps.settings.getNotificationSettings()).notifications[0]).toMatchObject({ numTimesFired: 1, lastAttemptFailed: false })
  await deps.background.notifications.stop()
})

test('a settings save or read that throws while an event is sent is logged and does not block later events', async () => {
  const { url, received } = startSink()
  const { service, deps, stored } = await setup({ appriseApiUrl: url, notificationDelay: 5, notifications: [notification()] })
  const save = spyOn(deps.settings, 'saveNotificationSettings').mockRejectedValueOnce(new Error('save failed'))
  await service.fireTestEvent(false)
  await Bun.sleep(30) // past notificationDelay
  // First read answers, the next one (inside the send) throws.
  const settings = await stored()
  const read = spyOn(deps.settings, 'getNotificationSettings').mockResolvedValueOnce(settings).mockRejectedValueOnce(new Error('read failed'))
  await service.fireTestEvent(false)
  await Bun.sleep(30)
  await service.fireTestEvent(false)
  save.mockRestore()
  read.mockRestore()
  expect(received).toHaveLength(2) // the first and the third event; the second failed before its post
  expect((await stored()).notifications[0]).toMatchObject({ numTimesFired: 1 })
  expect(errorLines()).toEqual([
    ['[NotificationManager] triggerNotification: onTest failed', new Error('save failed')],
    ['[NotificationManager] triggerNotification: onTest failed', new Error('read failed')]
  ])
})

test('an event whose settings cannot be read is logged and never rejects: its callers do not wait', async () => {
  const { service, deps } = await setup({ appriseApiUrl: 'http://127.0.0.1:1' })
  spyOn(deps.settings, 'getNotificationSettings').mockRejectedValue(new Error('database is locked'))
  const item = { id: 'i', libraryId: 'l', media: {} } as unknown as LibraryItemExpanded
  await Promise.all([
    service.onPodcastEpisodeDownloaded(item, {} as PodcastEpisodeRow),
    service.onBackupCompleted({ createdAt: 1, fullPath: '/b', fileSize: 1 }, 1, false),
    service.onBackupFailed('no space'),
    service.onRSSFeedFailed('https://feed.test', 1, 'Show'),
    service.onRSSFeedDisabled('https://feed.test', 1, 'Show')
  ])
  expect(errorLines()).toHaveLength(5)
})

test('an episode whose library cannot be read is sent all the same, without the library name', async () => {
  const sink = startSink()
  const { service, deps } = await setup({ appriseApiUrl: sink.url, notifications: [notification({ eventName: 'onPodcastEpisodeDownloaded', titleTemplate: '{{libraryName}}' })] })
  spyOn(deps.libraries, 'findByIdWithFolders').mockRejectedValue(new Error('database is locked'))
  await service.onPodcastEpisodeDownloaded({ id: 'i', libraryId: 'l', media: {} } as unknown as LibraryItemExpanded, {} as PodcastEpisodeRow)
  await until(() => sink.received.length === 1)
  expect(sink.received[0]!.body).toMatchObject({ title: 'Unknown' })
})
