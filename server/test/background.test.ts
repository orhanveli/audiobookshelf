import { afterEach, beforeEach, expect, spyOn, test, type Mock } from 'bun:test'
import { type BackgroundService, type BackgroundServices, idleService, startBackground, stopBackground } from '../src/background'
import { newPlaybackSession } from '../src/services/playback/sessions'
import { SHUTDOWN_TIMEOUT_MS } from '../src/shutdown'
import { makeApp, useTempDir } from './auth/helpers'
import { fixtureItemIds } from './helpers/fixture-items'
import { until } from './helpers/until'

useTempDir()

const SLOTS = ['streams', 'binaries', 'backups', 'cron', 'watcher', 'sockets', 'scan', 'downloads', 'mediaTools', 'notifications'] as const

/** Fake services that log `start:<slot>` / `stop:<slot>` into one array; a slot in `failing` rejects after logging. */
function recordingServices(failing: { start?: string; stop?: string } = {}) {
  const calls: string[] = []
  const service = (slot: string): BackgroundService => ({
    start: async () => {
      calls.push(`start:${slot}`)
      if (failing.start === slot) throw new Error(`${slot} start failed`)
    },
    stop: async () => {
      calls.push(`stop:${slot}`)
      if (failing.stop === slot) throw new Error(`${slot} stop failed`)
    }
  })
  const services = Object.fromEntries(SLOTS.map((slot) => [slot, service(slot)])) as unknown as BackgroundServices
  return { services, calls }
}

let error: Mock<typeof console.error>
beforeEach(() => {
  error = spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => error.mockRestore())

test('beforeListen starts streams, binaries, backups, cron, watcher in that order and not sockets', async () => {
  const { services, calls } = recordingServices()
  await startBackground(services, 'beforeListen')
  expect(calls).toEqual(['start:streams', 'start:binaries', 'start:backups', 'start:cron', 'start:watcher'])
})

test('afterListen starts sockets only', async () => {
  const { services, calls } = recordingServices()
  await startBackground(services, 'afterListen')
  expect(calls).toEqual(['start:sockets'])
})

test('a failing start rejects and later slots do not start', async () => {
  const { services, calls } = recordingServices({ start: 'backups' })
  await expect(startBackground(services, 'beforeListen')).rejects.toThrow('backups start failed')
  expect(calls).toEqual(['start:streams', 'start:binaries', 'start:backups'])
})

test('stopBackground stops watcher, sockets, scan, downloads, mediaTools, cron, backups, notifications, binaries in that order', async () => {
  const { services, calls } = recordingServices()
  await stopBackground(services)
  expect(calls).toEqual(['stop:watcher', 'stop:sockets', 'stop:scan', 'stop:downloads', 'stop:mediaTools', 'stop:cron', 'stop:backups', 'stop:notifications', 'stop:binaries'])
  expect(error).not.toHaveBeenCalled()
})

test('a failing stop is logged with logger.error and the next slots still stop', async () => {
  const { services, calls } = recordingServices({ stop: 'sockets' })
  await stopBackground(services)
  expect(calls).toEqual(['stop:watcher', 'stop:sockets', 'stop:scan', 'stop:downloads', 'stop:mediaTools', 'stop:cron', 'stop:backups', 'stop:notifications', 'stop:binaries'])
  expect(error).toHaveBeenCalledTimes(1)
  const [prefix, message, cause] = error.mock.calls[0]!
  expect(prefix).toMatch(/ ERROR:$/)
  expect(message).toBe('[Server] Failed to stop sockets')
  expect((cause as Error).message).toBe('sockets stop failed')
})

test('the slots that wait for running work stop at the same time, binaries only after all of them', async () => {
  const { services, calls } = recordingServices()
  const scan = Promise.withResolvers<void>()
  services.scan.stop = () => (calls.push('stop:scan'), scan.promise)
  const stopped = stopBackground(services)
  await Bun.sleep(5)
  expect(calls).toEqual(['stop:watcher', 'stop:sockets', 'stop:scan', 'stop:downloads', 'stop:mediaTools', 'stop:cron', 'stop:backups', 'stop:notifications'])
  scan.resolve()
  await stopped
  expect(calls.at(-1)).toBe('stop:binaries')
})

test('with work that never ends in every slot, the real services stop inside the shutdown limit and leave time for open HTTP requests', async () => {
  const { background, libraryItems, media, ports, settings } = (await makeApp()).deps
  const never = new Promise<void>(() => {})
  const busy = <T>(service: unknown) => service as T
  busy<{ libraryScans: Set<unknown> }>(ports.scan).libraryScans.add(never)
  busy<{ background: Set<unknown> }>(ports.podcastDownloads).background.add(never)
  busy<{ merge: { runs: Set<unknown> } }>(ports.mediaTools).merge.runs.add(never)
  busy<{ metadata: { embedding: unknown } }>(ports.mediaTools).metadata.embedding = never
  busy<{ running: Set<unknown> }>(ports.cron).running.add(never)
  busy<{ runBackup: () => unknown }>(ports.backups).runBackup = () => never
  const backup = ports.backups.create()
  const ffmpeg = spyOn(media, 'ffmpeg').mockReturnValue(never as never) // a child that does not exit, not even when it is killed
  const item = (await libraryItems.getExpandedById(fixtureItemIds().book1))!
  await ports.transcode.openStream(newPlaybackSession(item, 'user-1', 'html5', {} as never, 0), 0)
  const response = Promise.withResolvers<Response>()
  const fetched = spyOn(globalThis, 'fetch').mockReturnValue(response.promise as never)
  try {
    const stored = await settings.getNotificationSettings()
    const notification = { id: 'n1', libraryId: null, eventName: 'onTest', urls: ['json://a'], titleTemplate: '', bodyTemplate: '', enabled: true, type: 'info', lastFiredAt: null, lastAttemptFailed: false, numConsecutiveFailedAttempts: 0, numTimesFired: 0, createdAt: 1 }
    await settings.saveNotificationSettings({ ...stored, appriseApiUrl: 'http://127.0.0.1/notify', notifications: [notification] })
    const sent = ports.notifications.fireTestEvent(false)
    await until(() => ffmpeg.mock.calls.length === 1 && fetched.mock.calls.length === 1)

    const start = performance.now()
    await stopBackground(background)
    expect(performance.now() - start).toBeLessThan(SHUTDOWN_TIMEOUT_MS * 0.7)
    expect(await backup).toEqual({ ok: false, status: 500 })
    response.reject(new Error('the server is gone'))
    await sent
  } finally {
    fetched.mockRestore()
  }
}, 20_000)

test('idleService start and stop resolve at once', async () => {
  await expect(idleService.start()).resolves.toBeUndefined()
  await expect(idleService.stop()).resolves.toBeUndefined()
})
