import { describe, expect, spyOn, test } from 'bun:test'
import { BASE, login, makeApp, useTempDir } from '../auth/helpers'
import { recordingPorts } from '../helpers/recording-ports'

useTempDir()

async function adminApp() {
  const { ports, calls } = recordingPorts()
  const { app } = await makeApp({ ports })
  const { user } = (await (await login(app, 'admin')).json()) as { user: { accessToken: string } }
  const send = (method: string, path: string, body?: unknown) => app.request(`${BASE}/api${path}`, { method, headers: { authorization: `Bearer ${user.accessToken}`, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
  return { ports, calls, send }
}

describe('Plan 3 port calls', () => {
  test('POST /watcher/update: add, unlink and rename reach the watcher with legacy argument order', async () => {
    const { calls, send } = await adminApp()
    for (const body of [
      { libraryId: 'lib1', path: '/media/new', type: 'add' },
      { libraryId: 'lib1', path: '/media/gone', type: 'unlink' },
      { libraryId: 'lib1', path: '/media/to', oldPath: '/media/from', type: 'rename' }
    ]) {
      expect((await send('POST', '/watcher/update', body)).status).toBe(200)
    }
    expect(calls.filter((c) => c.port === 'watcher')).toEqual([
      { port: 'watcher', method: 'onFileAdded', args: ['lib1', '/media/new'] },
      { port: 'watcher', method: 'onFileRemoved', args: ['lib1', '/media/gone'] },
      { port: 'watcher', method: 'onFileRename', args: ['lib1', '/media/from', '/media/to'] }
    ])
  })

  test('GET /tasks?include=queue carries the task list and the embed-metadata queue from the ports', async () => {
    const { ports, send } = await adminApp()
    spyOn(ports.tasks, 'tasksJSON').mockReturnValue([{ id: 't1', action: 'embed-metadata' }])
    spyOn(ports.tasks, 'queuedEmbedMetadata').mockReturnValue({ libraryItemIds: ['li1'] })
    expect(await (await send('GET', '/tasks?include=queue')).json()).toEqual({
      tasks: [{ id: 't1', action: 'embed-metadata' }],
      queuedTaskData: { embedMetadata: { libraryItemIds: ['li1'] } }
    })
    expect(await (await send('GET', '/tasks')).json()).toEqual({ tasks: [{ id: 't1', action: 'embed-metadata' }] })
  })
})
