import { Database } from 'bun:sqlite'
import path from 'node:path'
import type { SocketCase } from '../src/types'

const db = new Database(path.resolve(import.meta.dir, '../fixtures/data/config/absdatabase.sqlite'), { readonly: true })
const podcastItem = db.query<{ id: string }, []>("SELECT id FROM libraryItems WHERE mediaType = 'podcast'").get()!.id
db.close()

const EVENTS = ['task_started', 'task_finished', 'episode_download_started', 'episode_download_queued', 'episode_download_finished', 'episode_download_queue_cleared']
const episode = (title: string, file: string) => ({ title, enclosure: { url: `{{stubOrigin}}/podcasts/${file}`, type: 'audio/mpeg' } })
const connectAdmin: SocketCase['steps'] = [{ connect: 'admin' }, { client: 'admin', waitFor: 'init' }]
const download = (...episodes: unknown[]): SocketCase['steps'][number] => ({ http: { method: 'POST', path: `/api/podcasts/${podcastItem}/download-episodes`, as: 'admin', body: episodes } })

// Random uuid and wall clock of the task at transcript index `i`.
const taskStarted = (i: number) => [`/admin/${i}/args/0/id`, `/admin/${i}/args/0/startedAt`]
const taskFinished = (i: number) => [...taskStarted(i), `/admin/${i}/args/0/finishedAt`]
// Random uuid and wall clock of the download at transcript index `i`.
const downloadPending = (i: number) => [`/admin/${i}/args/0/id`, `/admin/${i}/args/0/createdAt`]
const downloadFinished = (i: number) => [...downloadPending(i), `/admin/${i}/args/0/finishedAt`]

const base = {
  clients: { admin: { as: 'admin' } },
  record: { admin: EVENTS },
  env: { SSRF_REQUEST_FILTER_WHITELIST: '127.0.0.1' },
  mutates: true
} satisfies Partial<SocketCase>

export const socketCases: SocketCase[] = [
  {
    // The enclosure answers 404: a request error, which neither server retries.
    ...base,
    name: 'sockets: podcasts download fails on a missing enclosure',
    steps: [...connectAdmin, download(episode('Missing Episode', 'missing/ep.mp3')), { client: 'admin', waitFor: 'episode_download_finished', timeoutMs: 20000 }],
    allow: [
      // Random ids and wall clock, see the helpers: task_started, episode_download_started, task_finished, episode_download_finished.
      ...taskStarted(0),
      ...downloadPending(1),
      ...taskFinished(2),
      ...downloadFinished(3)
    ]
  },
  {
    // The first download is slow, so the second is queued and then cleared: it never starts.
    ...base,
    name: 'sockets: podcasts queue then clear',
    steps: [
      ...connectAdmin,
      download(episode('Slow Episode', 'slow-episode.mp3'), episode('Queued Episode', 'episode.mp3')),
      { client: 'admin', waitFor: 'episode_download_queued' },
      { http: { method: 'GET', path: `/api/podcasts/${podcastItem}/clear-queue`, as: 'admin' } },
      { client: 'admin', waitFor: 'episode_download_queue_cleared' },
      { client: 'admin', waitFor: 'episode_download_finished', timeoutMs: 20000 },
      { sleep: 500 }
    ],
    allow: [
      // Random ids and wall clock, see the helpers: task_started, episode_download_started, episode_download_queued,
      // (episode_download_queue_cleared), task_finished, episode_download_finished.
      ...taskStarted(0),
      ...downloadPending(1),
      ...downloadPending(2),
      ...taskFinished(4),
      ...downloadFinished(5)
    ]
  }
]
