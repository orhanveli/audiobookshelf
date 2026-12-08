import { expect, test } from 'bun:test'
import { PortNotReadyError } from '../../src/ports'
import { noopPorts } from '../../src/ports/noop'
import type { AppConfig } from '../../src/config'
import type { SettingsService } from '../../src/services/settings'
import { RECORDING_BACKUP_PATH, recordingPorts } from '../helpers/recording-ports'

const settings = { serverSettings: { backupPath: '/data/backups' } } as SettingsService

test('no-op ports answer legacy idle values and reject awaited work with PortNotReadyError', async () => {
  const ports = noopPorts({ backupPathOverride: '/env/backups' } as AppConfig, settings)
  expect(ports.realtime.getUsersOnline()).toEqual([])
  expect(ports.tasks.tasksJSON()).toEqual([])
  expect(ports.tasks.queuedEmbedMetadata()).toEqual([])
  expect(() => ports.tasks.createAndAddTask('a', { text: 't', key: 'k' }, null, true).setFinished()).not.toThrow()
  expect(ports.scan.isScanning('L1')).toBe(false)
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
  for (const call of [ports.scan.scanLibraryItem('i'), ports.backups.create(), ports.backups.apply('b'), ports.email.sendTest(), ports.notifications.fireTestEvent(), ports.mediaTools.ffprobe('/x')]) {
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
