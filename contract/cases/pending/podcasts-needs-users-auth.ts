// PENDING: every fixture user may download, so the `canDownload` 403 of `POST /podcasts/episodes/batch/download` needs a setup that takes
// the permission away with A3's `PATCH /users/:id`, not merged yet. Move into contract/cases/podcasts-episodes.ts when it is. The 403 is
// pinned meanwhile in server/test/podcasts/episodes.test.ts.
import { Database } from 'bun:sqlite'
import path from 'node:path'
import type { ContractCase } from '../../src/types'

const db = new Database(path.resolve(import.meta.dir, '../../fixtures/data/config/absdatabase.sqlite'), { readonly: true })
const podcastItem = db.query<{ id: string }, []>("SELECT id FROM libraryItems WHERE mediaType = 'podcast'").get()!.id
const episode = db.query<{ id: string }, []>("SELECT id FROM podcastEpisodes WHERE title = 'Episode One'").get()!.id
const guest = db.query<{ id: string }, []>("SELECT id FROM users WHERE username = 'guest'").get()!.id
db.close()

export const cases: ContractCase[] = [
  {
    name: 'podcasts: batch download without the download permission (403)',
    method: 'POST',
    path: '/api/podcasts/episodes/batch/download',
    as: 'guest',
    body: { episodes: [{ libraryItemId: podcastItem, episodeId: episode }] },
    setup: [{ method: 'PATCH', path: `/api/users/${guest}`, as: 'root', body: { permissions: { download: false } } }]
  }
]
