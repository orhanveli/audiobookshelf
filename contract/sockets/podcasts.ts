import { Database } from 'bun:sqlite'
import path from 'node:path'
import type { SocketCase } from '../src/types'

const db = new Database(path.resolve(import.meta.dir, '../fixtures/data/config/absdatabase.sqlite'), { readonly: true })
const podcastItem = db.query<{ id: string }, []>("SELECT id FROM libraryItems WHERE mediaType = 'podcast'").get()!.id
const podcastFolder = db.query<{ id: string; libraryId: string }, []>("SELECT f.id, f.libraryId FROM libraryFolders f JOIN libraries l ON l.id = f.libraryId WHERE l.mediaType = 'podcast'").get()!
db.close()

const EVENTS = ['task_started', 'task_finished', 'episode_download_started', 'episode_download_queued', 'episode_download_finished', 'episode_download_queue_cleared']
const episode = (title: string, file: string) => ({ title, enclosure: { url: `{{stubOrigin}}/podcasts/${file}`, type: 'audio/mpeg' } })
// Every field that an episode of the feed can have.
const fullEpisode = {
  title: 'Stub Episode',
  subtitle: 'Stub subtitle',
  description: '<p>Stub description</p>',
  descriptionPlain: 'Stub description',
  pubDate: '2024-12-02T10:00:00Z', // ISO, as the new server tags it (upstream #4453): both files are the same, byte for byte
  publishedAt: 1733133600000,
  season: '1',
  episode: '3',
  episodeType: 'full',
  guid: 'stub-guid',
  chapters: [{ id: 0, start: 0, end: 1, title: 'Intro' }],
  enclosure: { url: '{{stubOrigin}}/podcasts/episode.mp3', type: 'audio/mpeg', length: '1234' }
}
const connectAdmin: SocketCase['steps'] = [{ connect: 'admin' }, { client: 'admin', waitFor: 'init' }]
const download = (...episodes: unknown[]): SocketCase['steps'][number] => ({ http: { method: 'POST', path: `/api/podcasts/${podcastItem}/download-episodes`, as: 'admin', body: episodes } })

// Random uuid and wall clock of the task at transcript index `i`.
const taskStarted = (i: number) => [`/admin/${i}/args/0/id`, `/admin/${i}/args/0/startedAt`]
const taskFinished = (i: number) => [...taskStarted(i), `/admin/${i}/args/0/finishedAt`]
// Random uuid and wall clock of the download at transcript index `i`.
const downloadPending = (i: number) => [`/admin/${i}/args/0/id`, `/admin/${i}/args/0/createdAt`]
const downloadFinished = (i: number) => [...downloadPending(i), `/admin/${i}/args/0/finishedAt`]

// The new file's inode, times and the wall clock on each server, in a library file or audio file at `at`.
const newFile = (at: string) => ['ino', 'metadata/mtimeMs', 'metadata/ctimeMs', 'metadata/birthtimeMs', 'addedAt', 'updatedAt'].map((key) => `${at}/${key}`)
// The same, the random uuid of the added episode at `at`, and the inode in its track's url.
const newEpisode = (at: string) => [`${at}/id`, `${at}/addedAt`, `${at}/updatedAt`, ...newFile(`${at}/audioFile`), ...newFile(`${at}/audioTrack`), `${at}/audioTrack/contentUrl`]
// The podcast item at `at` with the new episode and its file, each the third.
const itemWithNewEpisode = (at: string) => [`${at}/updatedAt`, ...newEpisode(`${at}/media/episodes/2`), ...newFile(`${at}/libraryFiles/2`)]
// `newFile` inside a JSON column. The fixture's own files are masked with it; the transcript compares them.
const fileMasks = ['"ino":"\\d+"', '"(mtimeMs|ctimeMs|birthtimeMs|addedAt|updatedAt)":\\d+']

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
    // The transcript: task_started, episode_download_started, item_updated, episode_added, task_finished, episode_download_finished.
    ...base,
    name: 'sockets: podcasts download episode',
    record: { admin: [...EVENTS, 'item_updated', 'episode_added'] },
    // Without an author the new server writes no `album_artist` tag, which legacy never writes (upstream #5886).
    setup: [{ method: 'PATCH', path: `/api/items/${podcastItem}/media`, as: 'admin', body: { metadata: { author: null } } }],
    steps: [...connectAdmin, download(fullEpisode), { client: 'admin', waitFor: 'episode_download_finished', timeoutMs: 20000 }],
    dbTables: ['libraryItems', 'podcasts', 'podcastEpisodes'],
    dbMasks: { libraryItems: fileMasks, podcastEpisodes: fileMasks },
    allow: [
      // Random ids, inodes and wall clock, see the helpers.
      ...taskStarted(0),
      ...downloadPending(1),
      ...itemWithNewEpisode('/admin/2/args/0'),
      ...newEpisode('/admin/3/args/0'),
      ...itemWithNewEpisode('/admin/3/args/0/libraryItem'),
      ...taskFinished(4),
      ...downloadFinished(5),
      '/libraryItems/0/updatedAt',
      '/podcasts/0/updatedAt',
      ...['id', 'createdAt', 'updatedAt'].map((column) => `/podcastEpisodes/2/${column}`)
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
  },
  {
    // One podcast with a cover, one whose title is taken by then, one that fails. The transcript: task_started, item_added, the two
    // failed feeds' task_started, task_finished.
    ...base,
    name: 'sockets: podcasts opml import',
    record: { admin: ['task_started', 'task_finished', 'item_added'] },
    steps: [
      ...connectAdmin,
      {
        http: {
          method: 'POST',
          path: '/api/podcasts/opml/create',
          as: 'admin',
          body: { feeds: ['cover-feed.xml', 'local-feed.xml', 'error.xml'].map((file) => `{{stubOrigin}}/podcasts/${file}`), libraryId: podcastFolder.libraryId, folderId: podcastFolder.id, autoDownloadEpisodes: false }
        }
      },
      { client: 'admin', waitFor: 'task_finished', timeoutMs: 20000 }
    ],
    dbTables: ['libraryItems', 'podcasts', 'podcastEpisodes'],
    dbMasks: { libraryItems: fileMasks },
    allow: [
      // Random ids, inodes and wall clock, see the helpers: the import, the new item with its cover, the two failed feeds.
      ...taskStarted(0),
      ...['id', 'ino', 'mtimeMs', 'ctimeMs', 'birthtimeMs', 'addedAt', 'updatedAt', 'media/id', 'media/libraryItemId', 'media/lastEpisodeCheck'].map((key) => `/admin/1/args/0/${key}`),
      ...newFile('/admin/1/args/0/libraryFiles/0'),
      ...taskFinished(2),
      ...taskFinished(3),
      // Security fix (server/porting/podcasts.md): the task shows the feed's host, not its URL.
      '/admin/3/args/0/description',
      '/admin/3/args/0/descriptionSubs/0',
      ...taskFinished(4),
      ...['id', 'ino', 'mediaId', 'mtime', 'ctime', 'birthtime', 'createdAt', 'updatedAt'].map((column) => `/libraryItems/4/${column}`),
      ...['id', 'lastEpisodeCheck', 'createdAt', 'updatedAt'].map((column) => `/podcasts/1/${column}`)
    ]
  }
]
