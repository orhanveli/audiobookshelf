// Never loaded (`cases/pending/` is not discovered). INTENDED DEVIATION, not a missing route: legacy and this server differ on
// purpose (legacy security bug fixed, P2-R33; row in server/porting/playback.md), so this case will never match.
// Run it by moving it under `contract/cases/` and expect exactly the diff noted.
import { Database } from 'bun:sqlite'
import path from 'node:path'
import type { ContractCase } from '../../src/types'

const db = new Database(path.resolve(import.meta.dir, '../../fixtures/data/config/absdatabase.sqlite'), { readonly: true })
const soloBook = db.query<{ id: string }, []>("SELECT id FROM books WHERE title = 'Book Solo'").get()!.id
db.close()

const cookie = { Cookie: 'share_session_id={{var:sid}}' }
const shareZero = { method: 'POST' as const, path: '/api/share/mediaitem', as: 'admin' as const, body: { slug: 'zero-share', expiresAt: 0, mediaItemType: 'book', mediaItemId: soloBook, isDownloadable: '0' } }

export const cases: ContractCase[] = [
  // A share created with isDownloadable '0' (a form checkbox sends strings). Legacy keeps '0' in memory (truthy) and serves the
  // download until a restart reloads the stored 0; this server tracks the stored value and refuses at once.
  {
    name: "public: share created with isDownloadable '0', open",
    method: 'GET',
    path: '/public/share/zero-share',
    as: 'anon',
    setup: [shareZero],
    mutates: true,
    pairGroup: 'public-share-zero',
    capture: { sid: '/playbackSession/deviceInfo/deviceId' },
    // Expected diff besides the per-server ids and clock values: `/isDownloadable` legacy "0", next false.
    allow: ['/id', '/createdAt', '/updatedAt', '/playbackSession/id', '/playbackSession/startedAt', '/playbackSession/updatedAt', '/playbackSession/date', '/playbackSession/dayOfWeek', '/playbackSession/serverVersion', '/playbackSession/deviceInfo/id', '/playbackSession/deviceInfo/deviceId', '/playbackSession/deviceInfo/clientVersion']
  },
  // Expected diff: legacy 200 application/zip (the whole item), next 403 `Download is not allowed for this item`.
  { name: "public: share created with isDownloadable '0', download", method: 'GET', path: '/public/share/zero-share/download', as: 'anon', headers: cookie, mutates: true, pairGroup: 'public-share-zero' }
]
