import { afterEach, beforeEach, expect, spyOn, test, type Mock } from 'bun:test'
import { type BackgroundService, type BackgroundServices, idleService, startBackground, stopBackground } from '../src/background'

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

test('idleService start and stop resolve at once', async () => {
  await expect(idleService.start()).resolves.toBeUndefined()
  await expect(idleService.stop()).resolves.toBeUndefined()
})
