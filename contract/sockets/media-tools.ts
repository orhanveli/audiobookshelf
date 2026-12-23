// Plan 3 media tools (MT): m4b encode events.
import { Database } from 'bun:sqlite'
import path from 'node:path'
import type { ContractRequest, SocketCase } from '../src/types'

const db = new Database(path.resolve(import.meta.dir, '../fixtures/data/config/absdatabase.sqlite'), { readonly: true })
const { id: bookSolo, libraryId } = db.query<{ id: string; libraryId: string }, [string]>('SELECT li.id, li.libraryId FROM libraryItems li JOIN books b ON b.id = li.mediaId WHERE b.title = ?').get('Book Solo')!
db.close()

const encodePath = `/api/tools/item/${bookSolo}/encode-m4b`
// The encode changes files in the library folder; a watcher that sees that adds its own `watcher-scan` task to the events, sooner or later.
const watcherOff: ContractRequest = { method: 'PATCH', path: `/api/libraries/${libraryId}`, as: 'admin', body: { settings: { disableWatcher: true } } }
// Progress events are left out: how many ffmpeg reports depends on its timing.
const encodeEvents = ['task_started', 'track_started', 'track_finished', 'task_finished']
/** The task's random uuid and its wall-clock times, at the task events' places in the transcript. */
const taskValues = (started: number, finished: number) => [`/admin/${started}/args/0/id`, `/admin/${started}/args/0/startedAt`, `/admin/${finished}/args/0/id`, `/admin/${finished}/args/0/startedAt`, `/admin/${finished}/args/0/finishedAt`]

export const socketCases: SocketCase[] = [
  {
    name: 'sockets: media-tools encode m4b',
    clients: { admin: { as: 'admin' } },
    steps: [{ connect: 'admin' }, { client: 'admin', waitFor: 'init' }, { http: { method: 'POST', path: encodePath, as: 'admin' } }, { client: 'admin', waitFor: 'task_finished', timeoutMs: 30_000 }],
    record: { admin: encodeEvents },
    mutates: true,
    setup: [watcherOff],
    allow: taskValues(0, 3)
  },
  {
    name: 'sockets: media-tools cancel encode',
    clients: { admin: { as: 'admin' } },
    steps: [{ connect: 'admin' }, { client: 'admin', waitFor: 'init' }, { http: { method: 'POST', path: encodePath, as: 'admin' } }, { client: 'admin', waitFor: 'track_started' }, { http: { method: 'DELETE', path: encodePath, as: 'admin' } }, { client: 'admin', waitFor: 'task_finished', timeoutMs: 30_000 }],
    record: { admin: encodeEvents },
    mutates: true,
    setup: [watcherOff],
    allow: [
      ...taskValues(0, 2),
      // Legacy serialises its live fluent-ffmpeg command (`task.data.ffmpeg`) into the event; no client reads it (server/porting/media-tools.md).
      '/admin/2/args/0/data/ffmpeg'
    ],
    env: { FFMPEG_PATH: path.resolve(import.meta.dir, '../fixtures/bin/slow-ffmpeg.sh') }
  }
]
