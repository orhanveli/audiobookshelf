// PENDING (Plan 3): the success paths of A6 routes that hand work to legacy's `PodcastManager`, which Plan 3 ports behind
// `PodcastDownloadPort`. The permission and validation cases of the same routes are live in contract/cases/podcasts-*.ts.
// Move these into contract/cases/ when Plan 3's port is in place.
import { Database } from 'bun:sqlite'
import path from 'node:path'
import type { ContractCase } from '../../../src/types'

const db = new Database(path.resolve(import.meta.dir, '../../../fixtures/data/config/absdatabase.sqlite'), { readonly: true })
const podcastsLibrary = db.query<{ id: string }, []>("SELECT id FROM libraries WHERE mediaType = 'podcast'").get()!.id
const podcastsFolder = db.query<{ id: string }, [string]>('SELECT id FROM libraryFolders WHERE libraryId = ?').get(podcastsLibrary)!.id
db.close()

const whitelist = { SSRF_REQUEST_FILTER_WHITELIST: '127.0.0.1' }
const podcastItem = (() => {
  const d = new Database(path.resolve(import.meta.dir, '../../../fixtures/data/config/absdatabase.sqlite'), { readonly: true })
  const id = d.query<{ id: string }, []>("SELECT id FROM libraryItems WHERE mediaType = 'podcast'").get()!.id
  d.close()
  return id
})()

export const cases: ContractCase[] = [
  // Legacy answers 200 at once and creates the podcasts in the background (`createPodcastsFromFeedUrls`): the new items appear afterwards.
  {
    name: 'podcasts: opml create as admin',
    method: 'POST',
    path: '/api/podcasts/opml/create',
    as: 'admin',
    body: { feeds: ['{{stubOrigin}}/podcasts/feed.xml'], libraryId: podcastsLibrary, folderId: podcastsFolder, autoDownloadEpisodes: false },
    env: whitelist,
    mutates: true,
    dbTables: ['libraryItems', 'podcasts', 'podcastEpisodes']
  },
  // Legacy answers 200 at once and queues the episodes (`downloadPodcastEpisodes(item, episodes)`, no auto-download flag); the
  // episode rows and files appear once each download finishes. The port call is pinned in server/test/podcasts/check-new.test.ts.
  {
    name: 'podcasts: download episodes as admin',
    method: 'POST',
    path: `/api/podcasts/${podcastItem}/download-episodes`,
    as: 'admin',
    body: [{ title: 'Stub Episode', enclosure: { url: '{{stubOrigin}}/podcasts/episode.mp3', type: 'audio/mpeg' } }],
    env: whitelist,
    mutates: true,
    dbTables: ['libraryItems', 'podcasts', 'podcastEpisodes']
  }
]
