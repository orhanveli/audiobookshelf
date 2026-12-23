// Plan 3 podcasts (PD): the success paths of the routes that hand work to `PodcastDownloadPort`. Their permission and 4xx cases are in `cases/podcasts-queue.ts`.
import { Database } from 'bun:sqlite'
import path from 'node:path'
import type { ContractCase } from '../src/types'

const db = new Database(path.resolve(import.meta.dir, '../fixtures/data/config/absdatabase.sqlite'), { readonly: true })
const podcastItem = db.query<{ id: string }, []>("SELECT id FROM libraryItems WHERE mediaType = 'podcast'").get()!.id
db.close()

export const cases: ContractCase[] = [
  // No `dbTables`: the download outlives the response. `sockets: podcasts download episode` compares the rows once it finished; the
  // server pair of a mutating case is its own, so this download ends with it.
  {
    name: 'podcasts: download episodes as admin',
    method: 'POST',
    path: `/api/podcasts/${podcastItem}/download-episodes`,
    as: 'admin',
    body: [{ title: 'Stub Episode', enclosure: { url: '{{stubOrigin}}/podcasts/episode.mp3', type: 'audio/mpeg' } }],
    env: { SSRF_REQUEST_FILTER_WHITELIST: '127.0.0.1' },
    mutates: true
  }
]
