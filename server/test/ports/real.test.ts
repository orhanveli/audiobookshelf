import { afterEach, expect, spyOn, test } from 'bun:test'
import { idleService } from '../../src/background'
import { BackupService } from '../../src/backups-notify/backup-service'
import { EmailService } from '../../src/backups-notify/email-service'
import { NotificationService } from '../../src/backups-notify/notification-service'
import { FfmpegRunner } from '../../src/media/ffmpeg'
import { MediaToolsService } from '../../src/media-tools/media-tools-service'
import { TranscodeService } from '../../src/media-tools/transcode-service'
import type { Plan3Ports } from '../../src/ports'
import type { PortContext } from '../../src/ports/context'
import * as noop from '../../src/ports/noop'
import * as real from '../../src/ports/real'
import { SocketService } from '../../src/realtime/socket-service'
import { TaskService } from '../../src/realtime/task-service'
import { ScanService } from '../../src/scanner/scan-service'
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

test('createPorts answers the SocketService as realtime, the TaskService as tasks, each area\'s service as its port and the no-op entries for the ports no area has replaced yet', async () => {
  const { deps, created, noop } = await composeObserved()
  const { ports, sockets } = created!
  expect(sockets).toBeInstanceOf(SocketService)
  expect(ports.realtime).toBe(sockets)
  expect(ports.tasks).toBeInstanceOf(TaskService)
  expect(ports.watcher).toBeInstanceOf(WatcherService)
  expect(ports.cron).toBeInstanceOf(CronService)
  expect(ports.notifications).toBeInstanceOf(NotificationService)
  expect(ports.email).toBeInstanceOf(EmailService)
  expect(ports.backups).toBeInstanceOf(BackupService)
  expect(ports.mediaTools).toBeInstanceOf(MediaToolsService)
  expect(ports.transcode).toBeInstanceOf(TranscodeService)
  expect(ports.scan).toBeInstanceOf(ScanService)
  const queued = [{ libraryItemId: 'x' }]
  spies.push(spyOn(ports.mediaTools as MediaToolsService, 'queuedTaskData').mockReturnValue(queued))
  expect(ports.tasks.queuedEmbedMetadata()).toBe(queued)
  const others = ['podcastDownloads'] as const
  expect(Object.keys(ports).sort()).toEqual(['realtime', 'tasks', 'watcher', 'cron', 'notifications', 'email', 'backups', 'mediaTools', 'transcode', 'scan', ...others].sort())
  for (const port of others) expect(ports[port]).toBe(noop![port])
  // No `opts.ports`: the composed deps carry the real ports.
  expect(deps.ports).toBe(ports)
})

test('createPorts fills binaries with the FfmpegRunner, sockets with the SocketService, watcher, cron, notifications and backups with their ports, streams with the orphan clean-up, mediaTools and scan with the stop of their services and every other slot with idleService', async () => {
  const { deps, created } = await composeObserved()
  const { background, ports, sockets } = created!
  expect(background.binaries).toBeInstanceOf(FfmpegRunner)
  expect(background.sockets).toBe(sockets)
  expect<unknown>(background.watcher).toBe(ports.watcher)
  expect<unknown>(background.cron).toBe(ports.cron)
  expect<unknown>(background.notifications).toBe(ports.notifications)
  expect<unknown>(background.backups).toBe(ports.backups)
  const orphans = spyOn(ports.transcode as TranscodeService, 'removeOrphanStreams').mockResolvedValue()
  spies.push(orphans)
  await background.streams.start()
  expect(orphans).toHaveBeenCalledTimes(1)
  const stops = [spyOn(ports.mediaTools as MediaToolsService, 'stop'), spyOn(ports.transcode as TranscodeService, 'stop')]
  spies.push(...stops)
  await background.mediaTools.stop()
  for (const stop of stops) expect(stop).toHaveBeenCalledTimes(1)
  const stopScans = spyOn(ports.scan as ScanService, 'stop')
  spies.push(stopScans)
  await background.scan.stop()
  expect(stopScans).toHaveBeenCalledTimes(1)
  const idle = ['downloads'] as const
  expect(Object.keys(background).sort()).toEqual(['binaries', 'sockets', 'watcher', 'cron', 'streams', 'mediaTools', 'notifications', 'backups', 'scan', ...idle].sort())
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
