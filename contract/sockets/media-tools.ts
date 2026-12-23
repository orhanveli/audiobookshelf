// Plan 3 media tools (MT): m4b encode, metadata embed and HLS stream events.
import { Database } from 'bun:sqlite'
import path from 'node:path'
import type { ContractRequest, SocketCase } from '../src/types'

const db = new Database(path.resolve(import.meta.dir, '../fixtures/data/config/absdatabase.sqlite'), { readonly: true })
const itemOf = (title: string) => db.query<{ id: string; libraryId: string }, [string]>('SELECT li.id, li.libraryId FROM libraryItems li JOIN books b ON b.id = li.mediaId WHERE b.title = ?').get(title)!
const { id: bookSolo, libraryId } = itemOf('Book Solo')
const { id: book1 } = itemOf('Book 1') // same library
db.close()

const encodePath = `/api/tools/item/${bookSolo}/encode-m4b`
// An encode or embed changes files in the library folder; a watcher that sees that adds its own `watcher-scan` task to the events, sooner or later.
const watcherOff: ContractRequest = { method: 'PATCH', path: `/api/libraries/${libraryId}`, as: 'admin', body: { settings: { disableWatcher: true } } }
// Progress events are left out: how many ffmpeg reports depends on its timing.
const taskEvents = ['task_started', 'track_started', 'track_finished', 'task_finished']
/** The task's random uuid and its wall-clock times, at the task events' places in the transcript. */
const taskValues = (started: number, finished: number) => [`/admin/${started}/args/0/id`, `/admin/${started}/args/0/startedAt`, `/admin/${finished}/args/0/id`, `/admin/${finished}/args/0/startedAt`, `/admin/${finished}/args/0/finishedAt`]

// The session id is random; it is the stream's id and part of its paths.
const streamId = (index: number) => [`/user/${index}/args/0/id`, `/user/${index}/args/0/playlistPath`, `/user/${index}/args/0/clientPlaylistUri`]
const playTranscoded: ContractRequest = { method: 'POST', path: `/api/items/${bookSolo}/play`, as: 'user', body: { deviceInfo: { deviceId: 'contract-stream' }, mediaPlayer: 'html5' } }

export const socketCases: SocketCase[] = [
  {
    name: 'sockets: media-tools encode m4b',
    clients: { admin: { as: 'admin' } },
    steps: [{ connect: 'admin' }, { client: 'admin', waitFor: 'init' }, { http: { method: 'POST', path: encodePath, as: 'admin' } }, { client: 'admin', waitFor: 'task_finished', timeoutMs: 30_000 }],
    record: { admin: taskEvents },
    mutates: true,
    setup: [watcherOff],
    allow: taskValues(0, 3)
  },
  {
    name: 'sockets: media-tools cancel encode',
    clients: { admin: { as: 'admin' } },
    steps: [{ connect: 'admin' }, { client: 'admin', waitFor: 'init' }, { http: { method: 'POST', path: encodePath, as: 'admin' } }, { client: 'admin', waitFor: 'track_started' }, { http: { method: 'DELETE', path: encodePath, as: 'admin' } }, { client: 'admin', waitFor: 'task_finished', timeoutMs: 30_000 }],
    record: { admin: taskEvents },
    mutates: true,
    setup: [watcherOff],
    allow: [
      ...taskValues(0, 2),
      // Legacy serialises its live fluent-ffmpeg command (`task.data.ffmpeg`) into the event; no client reads it (server/porting/media-tools.md).
      '/admin/2/args/0/data/ffmpeg'
    ],
    env: { FFMPEG_PATH: path.resolve(import.meta.dir, '../fixtures/bin/slow-ffmpeg.sh') }
  },
  {
    // Book 1 (two files) runs, Book Solo waits in the queue: 0 task_started, 1 queued, 2-5 its tracks, 6 task_finished, 7 dequeued, 8 task_started, 9-10 its track, 11 task_finished.
    name: 'sockets: media-tools embed queue',
    clients: { admin: { as: 'admin' } },
    steps: [
      { connect: 'admin' },
      { client: 'admin', waitFor: 'init' },
      { http: { method: 'POST', path: '/api/tools/batch/embed-metadata?backup=1', as: 'admin', body: { libraryItemIds: [book1, bookSolo] } } },
      { client: 'admin', waitFor: 'task_finished', timeoutMs: 60_000 },
      { client: 'admin', waitFor: 'task_finished', timeoutMs: 60_000 }
    ],
    record: { admin: ['metadata_embed_queue_update', ...taskEvents] },
    mutates: true,
    setup: [watcherOff],
    allow: [...taskValues(0, 6), ...taskValues(8, 11)]
  },
  {
    // The second play closes the device's first session, and its stream, before it opens its own.
    name: 'sockets: media-tools transcode stream',
    clients: { user: { as: 'user' } },
    steps: [
      { connect: 'user' },
      { client: 'user', waitFor: 'init' },
      { http: playTranscoded },
      { client: 'user', waitFor: 'stream_open', timeoutMs: 10_000 },
      { http: playTranscoded },
      { client: 'user', waitFor: 'stream_closed' },
      { client: 'user', waitFor: 'stream_open', timeoutMs: 10_000 }
    ],
    record: { user: ['stream_open', 'stream_closed'] },
    mutates: true,
    allow: [...streamId(0), '/user/1/args/0', ...streamId(2)]
  }
]
