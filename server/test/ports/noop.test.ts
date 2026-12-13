import { expect, spyOn, test } from 'bun:test'
import * as itemsArea from '../../src/areas/items'
import { makeApp, useTempDir } from '../auth/helpers'
import { PortNotReadyError } from '../../src/ports'
import { noopPorts } from '../../src/ports/noop'
import type { AppConfig } from '../../src/config'
import type { SettingsService } from '../../src/services/settings'
import { RECORDING_BACKUP_PATH, recordingPorts } from '../helpers/recording-ports'

useTempDir()

const settings = { serverSettings: { backupPath: '/data/backups' } } as SettingsService

test('no-op ports answer legacy idle values and reject awaited work with PortNotReadyError', async () => {
  const ports = noopPorts({ backupPathOverride: '/env/backups' } as AppConfig, settings)
  expect(ports.realtime.getUsersOnline()).toEqual([])
  expect(ports.tasks.tasksJSON()).toEqual([])
  expect(ports.tasks.queuedEmbedMetadata()).toEqual([])
  expect(() => ports.tasks.createAndAddTask('a', { text: 't', key: 'k' }, null, true).setFinished()).not.toThrow()
  // Legacy `Task.setData` copies `data`, and each task has its own
  const data = { libraryId: 'L1' }
  const task = ports.tasks.createAndAddTask('a', { text: 't', key: 'k' }, null, true, data)
  task.data.scanResults = { updated: 1 }
  expect([data, task.data, ports.tasks.createAndAddTask('a', { text: 't', key: 'k' }, null, true).data]).toEqual([{ libraryId: 'L1' }, { libraryId: 'L1', scanResults: { updated: 1 } }, {}])
  expect(() => ports.tasks.taskFinished(task)).not.toThrow()
  expect(ports.scan.isScanCanceled('L1')).toBe(false)
  expect(() => (ports.scan.addScanning('L1'), ports.scan.removeScanning('L1'))).not.toThrow()
  expect(ports.scan.isScanning('L1')).toBe(false)
  await expect(ports.scan.scan({} as never, false)).resolves.toBeUndefined()
  expect(ports.podcastDownloads.getEpisodeDownloadsInQueue('i1')).toEqual([])
  expect(ports.podcastDownloads.currentDownload()).toBeNull()
  expect(JSON.stringify(ports.podcastDownloads.getDownloadQueueDetails('L1'))).toBe('{"queue":[]}')
  expect(ports.transcode.getStream('s')).toBeNull()
  expect(ports.mediaTools.isEncoding('i')).toBe(false)
  expect(ports.mediaTools.isEmbedding('i')).toBe(false)
  expect(ports.backups.list()).toEqual([])
  expect(ports.backups.filePath('b')).toBeNull()
  expect(ports.backups.backupPath()).toBe('/data/backups')
  expect(ports.backups.backupPathEnvSet()).toBe(true)
  expect(noopPorts({} as AppConfig, settings).backups.backupPathEnvSet()).toBe(false)
  await expect(ports.transcode.closeStream('s')).resolves.toBeUndefined()
  for (const call of [ports.scan.scanLibraryItem('i'), ports.backups.create(), ports.backups.apply('b'), ports.backups.upload({} as never), ports.email.sendTest(), ports.email.sendEBookToDevice('/b.epub', { name: 'K', email: 'k@x', availabilityOption: 'adminOrUp' }), ports.notifications.fireTestEvent(false), ports.mediaTools.ffprobe('/x')]) {
    await expect(call).rejects.toBeInstanceOf(PortNotReadyError)
  }
})

test('recording ports record every call in order and answer like the no-op ports', async () => {
  const { ports, calls } = recordingPorts()
  ports.realtime.emitter('item_updated', { id: 'i1' })
  ports.realtime.clientEmitter('u1', 'user_updated', { id: 'u1' })
  expect(ports.backups.backupPath()).toBe(RECORDING_BACKUP_PATH)
  await expect(ports.backups.create()).rejects.toBeInstanceOf(PortNotReadyError)
  expect(calls).toEqual([
    { port: 'realtime', method: 'emitter', args: ['item_updated', { id: 'i1' }] },
    { port: 'realtime', method: 'clientEmitter', args: ['u1', 'user_updated', { id: 'u1' }] },
    { port: 'backups', method: 'backupPath', args: [] },
    { port: 'backups', method: 'create', args: [] }
  ])
})

test('buildDeps takes the ports to use, so a test app records the calls its routes and bags make', async () => {
  const { ports, calls } = recordingPorts()
  const seen: unknown[] = []
  const spy = spyOn(itemsArea, 'createItemsArea').mockImplementation((base) => {
    seen.push(base.ports)
    return {} as itemsArea.ItemsArea
  })
  try {
    const { deps } = await makeApp({ ports })
    expect(deps.ports).toBe(ports)
    expect(seen).toEqual([ports])
    deps.ports.realtime.emitter('x', 1)
    expect(calls).toEqual([{ port: 'realtime', method: 'emitter', args: ['x', 1] }])
  } finally {
    spy.mockRestore()
  }
})
