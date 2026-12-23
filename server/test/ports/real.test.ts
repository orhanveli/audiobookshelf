import { afterEach, expect, spyOn, test } from 'bun:test'
import { idleService } from '../../src/background'
import { FfmpegRunner } from '../../src/media/ffmpeg'
import { PodcastDownloadService } from '../../src/podcasts/download-service'
import type { Plan3Ports } from '../../src/ports'
import type { PortContext } from '../../src/ports/context'
import * as noop from '../../src/ports/noop'
import * as real from '../../src/ports/real'
import { SocketService } from '../../src/realtime/socket-service'
import { TaskService } from '../../src/realtime/task-service'
import { CronService } from '../../src/watcher-cron/cron-service'
import { WatcherService } from '../../src/watcher-cron/watcher-service'
import { makeApp, useTempDir } from '../auth/helpers'

useTempDir()

const spies: Array<{ mockRestore(): void }> = []
afterEach(() => {
  while (spies.length) spies.pop()!.mockRestore()
})

/** `buildDeps` with `createPorts` and `noopPorts` observed: the context and results it built, and what `ctx.deps()` did before composition. */
async function composeObserved() {
  const createPorts = real.createPorts
  const noopPorts = noop.noopPorts
  const seen: { ctx?: PortContext; created?: ReturnType<typeof real.createPorts>; noop?: Plan3Ports; early?: unknown; earlyPorts?: unknown } = {}
  spies.push(
    spyOn(noop, 'noopPorts').mockImplementation((...args) => (seen.noop = noopPorts(...args))),
    spyOn(real, 'createPorts').mockImplementation((ctx) => {
      seen.ctx = ctx
      try {
        ctx.deps()
      } catch (error) {
        seen.early = error
      }
      try {
        ctx.ports()
      } catch (error) {
        seen.earlyPorts = error
      }
      return (seen.created = createPorts(ctx))
    })
  )
  const { deps } = await makeApp()
  return { deps, ...seen }
}

test('createPorts answers the SocketService as realtime, the TaskService as tasks, the WatcherService as watcher, the CronService as cron, the PodcastDownloadService as podcastDownloads and the no-op entries for the other six ports', async () => {
  const { deps, created, noop } = await composeObserved()
  const { ports, sockets } = created!
  expect(sockets).toBeInstanceOf(SocketService)
  expect(ports.realtime).toBe(sockets)
  expect(ports.tasks).toBeInstanceOf(TaskService)
  expect(ports.watcher).toBeInstanceOf(WatcherService)
  expect(ports.cron).toBeInstanceOf(CronService)
  expect(ports.podcastDownloads).toBeInstanceOf(PodcastDownloadService)
  const others = ['scan', 'transcode', 'mediaTools', 'backups', 'notifications', 'email'] as const
  expect(Object.keys(ports).sort()).toEqual(['realtime', 'tasks', 'watcher', 'cron', 'podcastDownloads', ...others].sort())
  for (const port of others) expect(ports[port]).toBe(noop![port])
  // No `opts.ports`: the composed deps carry the real ports.
  expect(deps.ports).toBe(ports)
})

test('createPorts fills binaries with the FfmpegRunner, sockets with the SocketService, watcher, cron and downloads with their ports and every other slot with idleService', async () => {
  const { deps, created } = await composeObserved()
  const { background, ports, sockets } = created!
  expect(background.binaries).toBeInstanceOf(FfmpegRunner)
  expect(background.sockets).toBe(sockets)
  expect<unknown>(background.watcher).toBe(ports.watcher)
  expect<unknown>(background.cron).toBe(ports.cron)
  expect<unknown>(background.downloads).toBe(ports.podcastDownloads)
  const idle = ['streams', 'backups', 'scan', 'mediaTools', 'notifications'] as const
  expect(Object.keys(background).sort()).toEqual(['binaries', 'sockets', 'watcher', 'cron', 'downloads', ...idle].sort())
  for (const slot of idle) expect(background[slot]).toBe(idleService)
  expect(deps.background).toBe(background)
  expect<unknown>(deps.media).toBe(background.binaries)
})

test('ctx.deps() and ctx.ports() read while createPorts runs throw "<deps|ports> read before buildDeps finished", and answer after', async () => {
  const { deps, ctx, early, earlyPorts } = await composeObserved()
  expect(early).toEqual(new Error('deps read before buildDeps finished'))
  expect(earlyPorts).toEqual(new Error('ports read before buildDeps finished'))
  expect(ctx!.deps()).toBe(deps)
  expect(ctx!.ports()).toBe(deps.ports)
})
