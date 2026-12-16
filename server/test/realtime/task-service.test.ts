import { expect, test } from 'bun:test'
import type { PortContext } from '../../src/ports/context'
import { TaskService } from '../../src/realtime/task-service'
import { recordingPorts } from '../helpers/recording-ports'

// Legacy `Task.toJSON()` (`objects/Task.js:39-59`) key order.
const TASK_JSON_KEYS = ['id', 'action', 'data', 'title', 'titleKey', 'titleSubs', 'description', 'descriptionKey', 'descriptionSubs', 'error', 'errorKey', 'errorSubs', 'showSuccess', 'isFailed', 'isFinished', 'startedAt', 'finishedAt']
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

function setup() {
  const { ports, calls } = recordingPorts()
  const service = new TaskService({ ports: () => ports } as unknown as PortContext)
  const emits = () => calls.filter((c) => c.port === 'realtime').map((c) => c.args)
  return { service, emits }
}

const scanTitle = { text: 'Scanning "Books"', key: 'MessageTaskScanningLibrary', subs: ['Books'] }

test('createAndAddTask lists the task and emits task_started', () => {
  const { service, emits } = setup()
  const before = Date.now()
  const task = service.createAndAddTask('library-scan', scanTitle, null, true, { libraryId: 'L1' })
  expect(service.tasksJSON()).toEqual([task.toJSON()])
  expect(emits()).toHaveLength(1)
  const [event, json] = emits()[0] as [string, Record<string, unknown>]
  expect(event).toBe('task_started')
  expect(Object.keys(json)).toEqual(TASK_JSON_KEYS)
  expect(json).toMatchObject({ action: 'library-scan', title: 'Scanning "Books"', titleKey: 'MessageTaskScanningLibrary', titleSubs: ['Books'], description: null, descriptionKey: null, descriptionSubs: null, error: null, errorKey: null, errorSubs: null, showSuccess: true, isFailed: false, isFinished: false, finishedAt: null })
  expect(json.id).toMatch(UUID_V4)
  expect(json.id).toBe(task.id)
  expect(json.startedAt as number).toBeGreaterThanOrEqual(before)
  expect(json.data).toEqual({ libraryId: 'L1' })
  task.data.scanResults = { added: 1 }
  expect(json.data).toEqual({ libraryId: 'L1' })
  expect(task.toJSON().data).toEqual({ libraryId: 'L1', scanResults: { added: 1 } })
})

test('a title without key or subs gives null key and subs', () => {
  const { service } = setup()
  const json = service.createAndAddTask('a', { text: 'T', key: '' }, { text: 'D', key: 'K' }, false).toJSON()
  expect([json.titleKey, json.titleSubs, json.description, json.descriptionKey, json.descriptionSubs, json.data]).toEqual([null, null, 'D', 'K', null, {}])
})

test('taskFinished removes a listed task and emits task_finished once', () => {
  const { service, emits } = setup()
  const task = service.createAndAddTask('a', scanTitle, null, true)
  const other = service.createAndAddTask('b', scanTitle, null, true)
  task.setFinished()
  service.taskFinished(task)
  service.taskFinished(task)
  expect(service.tasksJSON()).toEqual([other.toJSON()])
  expect(emits().map(([event]) => event)).toEqual(['task_started', 'task_started', 'task_finished'])
  expect(emits()[2]![1]).toEqual(task.toJSON())
})

test('createTask neither lists nor emits; addTask then does both', () => {
  const { service, emits } = setup()
  const task = service.createTask('embed-metadata', scanTitle, null, true, { libraryItemId: 'i1' })
  expect(task.action).toBe('embed-metadata')
  expect(service.tasksJSON()).toEqual([])
  expect(emits()).toEqual([])
  service.addTask(task)
  expect(service.tasksJSON()).toEqual([task.toJSON()])
  expect(emits()).toEqual([['task_started', task.toJSON()]])
})

test('tasksJSON answers listed tasks in insertion order', () => {
  const { service } = setup()
  const ids = ['a', 'b', 'c'].map((action) => service.createAndAddTask(action, scanTitle, null, true).id)
  expect(service.tasksJSON().map((t) => (t as { id: string }).id)).toEqual(ids)
})

test('createAndEmitFailedTask emits task_started with isFailed and isFinished true, error fields set, and never lists it', () => {
  const { service, emits } = setup()
  const task = service.createAndEmitFailedTask('encode-m4b', { text: 'Encoding', key: 'K1' }, { text: 'D', key: 'K2', subs: ['x'] }, { text: 'Boom', key: 'K3', subs: ['y'] })
  expect(service.tasksJSON()).toEqual([])
  expect(emits()).toEqual([['task_started', task.toJSON()]])
  expect(task.toJSON()).toMatchObject({ showSuccess: false, isFailed: true, isFinished: true, error: 'Boom', errorKey: 'K3', errorSubs: ['y'], description: 'D', descriptionKey: 'K2', descriptionSubs: ['x'], data: {} })
  expect(task.toJSON().finishedAt).toBeNumber()
  expect(Object.keys(task.toJSON())).toEqual(TASK_JSON_KEYS)
})

test('setFinished(desc) replaces the description; setFinished(null, true) clears it; setFailed sets error and finishes', () => {
  const { service } = setup()
  const desc = { text: 'D', key: 'K', subs: ['s'] }
  const a = service.createTask('a', scanTitle, desc, true)
  a.setFinished({ text: 'Done', key: 'KD' })
  expect(a.toJSON()).toMatchObject({ description: 'Done', descriptionKey: 'KD', descriptionSubs: null, isFinished: true, isFailed: false })
  expect(a.toJSON().finishedAt).toBeNumber()
  const b = service.createTask('b', scanTitle, desc, true)
  b.setFinished(null, true)
  expect(b.toJSON()).toMatchObject({ description: null, descriptionKey: null, descriptionSubs: null, isFinished: true })
  const c = service.createTask('c', scanTitle, desc, true)
  c.setFinished()
  expect(c.toJSON()).toMatchObject({ description: 'D', descriptionKey: 'K', descriptionSubs: ['s'], isFinished: true })
  // Legacy `if (desc) … else if (clearDescription)`: a new description wins over clearing.
  const e = service.createTask('e', scanTitle, desc, true)
  e.setFinished({ text: 'New', key: 'KN' }, true)
  expect(e.toJSON()).toMatchObject({ description: 'New', descriptionKey: 'KN', descriptionSubs: null, isFinished: true })
  const d = service.createTask('d', scanTitle, desc, true)
  d.setFailed({ text: 'Err', key: '' })
  expect(d.toJSON()).toMatchObject({ error: 'Err', errorKey: null, errorSubs: null, isFailed: true, isFinished: true, description: 'D' })
  expect(Object.keys(d.toJSON())).toEqual(TASK_JSON_KEYS)
})

test('queuedEmbedMetadata answers [] until useQueuedEmbedMetadata registers a function, then its result', () => {
  const { service } = setup()
  expect(service.queuedEmbedMetadata()).toEqual([])
  const queued = [{ id: 't1' }]
  service.useQueuedEmbedMetadata(() => queued)
  expect(service.queuedEmbedMetadata()).toBe(queued)
})
