// Never loaded (`cases/pending/` is not discovered). INTENDED DEVIATION, not a missing route: legacy and this server differ on
// purpose (legacy security bugs fixed, P2-R33 and P2-R51, and the P2-R53 error order; rows in server/porting/playback.md), so these cases will never match.
// Run it by moving it under `contract/cases/` and expect exactly the diff noted.
import { Database } from 'bun:sqlite'
import path from 'node:path'
import type { ContractCase } from '../../src/types'

const db = new Database(path.resolve(import.meta.dir, '../../fixtures/data/config/absdatabase.sqlite'), { readonly: true })
const soloBook = db.query<{ id: string }, []>("SELECT id FROM books WHERE title = 'Book Solo'").get()!.id
const admin = db.query<{ id: string }, []>("SELECT id FROM users WHERE username = 'admin'").get()!.id
const fixtureSlug = db.query<{ slug: string }, []>('SELECT slug FROM mediaItemShares').get()!.slug
db.close()

// P2-R51: the fixture admin may open every item; this takes explicit content away (Book Solo is explicit).
const adminNoExplicit = { method: 'PATCH' as const, path: `/api/users/${admin}`, as: 'root' as const, body: { permissions: { accessExplicitContent: false } } }
const shareSolo = { method: 'POST' as const, path: '/api/share/mediaitem', as: 'admin' as const, body: { slug: 'solo-share', expiresAt: 0, mediaItemType: 'book', mediaItemId: soloBook } }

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
  { name: "public: share created with isDownloadable '0', download", method: 'GET', path: '/public/share/zero-share/download', as: 'anon', headers: cookie, mutates: true, pairGroup: 'public-share-zero' },
  // P2-R51. Expected diff: legacy 201 with the new share, next 403 `Forbidden` (nothing written).
  { name: 'share: restricted admin shares a book they may not open', ...shareSolo, setup: [adminNoExplicit], mutates: true, dbTables: ['mediaItemShares'] },
  // P2-R51. Expected diff: legacy 200 with the share and a playback session, next 404 `Not Found` (the owner may no longer open the book).
  { name: 'public: share whose owner lost access to the book, open', method: 'GET', path: '/public/share/solo-share', as: 'anon', setup: [shareSolo, adminNoExplicit], mutates: true },
  // P2-R53. Expected diff: legacy 409 `Slug is already in use` (checked first), next 404 `Media item not found`.
  { name: 'share: create, unknown book with a slug in use', method: 'POST', path: '/api/share/mediaitem', as: 'admin', body: { slug: fixtureSlug, expiresAt: 0, mediaItemType: 'book', mediaItemId: '00000000-0000-4000-8000-000000000000' } }
]
