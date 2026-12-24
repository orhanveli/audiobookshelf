import { Database } from 'bun:sqlite'
import path from 'node:path'
import type { ContractCase } from '../src/types'

// Ids come from the committed fixture so a rebuilt fixture keeps the cases valid.
const db = new Database(path.resolve(import.meta.dir, '../fixtures/data/config/absdatabase.sqlite'), { readonly: true })
const fixtureShare = db.query<{ id: string; slug: string; mediaItemId: string }, []>('SELECT id, slug, mediaItemId FROM mediaItemShares').get()! // Book 1, no expiry
const soloBook = db.query<{ id: string }, []>("SELECT id FROM books WHERE title = 'Book Solo'").get()!.id
const ep1 = db.query<{ id: string }, []>("SELECT id FROM podcastEpisodes WHERE title = 'Episode One'").get()!.id
db.close()

const unknown = '00000000-0000-4000-8000-000000000000'
const create = (body: Record<string, unknown>) => ({ method: 'POST' as const, path: '/api/share/mediaitem', body })
const valid = { slug: 'contract-share', expiresAt: 0, mediaItemType: 'book', mediaItemId: soloBook, isDownloadable: false }
// The created share: its id and timestamps are made up per server.
const createdAllow = [
  '/id', // uuidv4 per server
  '/createdAt', // now
  '/updatedAt', // now
  '/mediaItemShares/1/id', // same uuid in the row
  '/mediaItemShares/1/createdAt', // now
  '/mediaItemShares/1/updatedAt' // now
]

export const cases: ContractCase[] = [
  // POST /share/mediaitem: admins only, then legacy's validation order.
  { name: 'share: create as admin', ...create(valid), as: 'admin', mutates: true, dbTables: ['mediaItemShares'], allow: createdAllow },
  { name: 'share: create as root, downloadable, expiring', ...create({ ...valid, isDownloadable: true, expiresAt: 4102444800000 }), as: 'root', mutates: true, dbTables: ['mediaItemShares'], allow: createdAllow },
  // `isDownloadable` omitted: the response has no such key and the row stores null.
  { name: 'share: create without isDownloadable', ...create({ slug: 'contract-share', expiresAt: 0, mediaItemType: 'book', mediaItemId: soloBook }), as: 'apikey', mutates: true, dbTables: ['mediaItemShares'], allow: createdAllow },
  { name: 'share: create podcast episode share', ...create({ ...valid, mediaItemType: 'podcastEpisode', mediaItemId: ep1 }), as: 'admin', mutates: true, dbTables: ['mediaItemShares'], allow: createdAllow },
  // Sequelize's BOOLEAN sanitizer runs on create: 'false' is stored and answered as false (the download then refuses, see public-share.ts).
  { name: "share: create with isDownloadable 'false'", ...create({ ...valid, isDownloadable: 'false' }), as: 'admin', mutates: true, dbTables: ['mediaItemShares'], allow: createdAllow },
  // '0' is left alone by the sanitizer: answered as '0', stored as 0 (the column's affinity), as in legacy.
  { name: "share: create with isDownloadable '0'", ...create({ ...valid, isDownloadable: '0' }), as: 'admin', mutates: true, dbTables: ['mediaItemShares'], allow: createdAllow },
  { name: "share: create with isDownloadable 'true'", ...create({ ...valid, isDownloadable: 'true' }), as: 'admin', mutates: true, dbTables: ['mediaItemShares'], allow: createdAllow },
  // A numeric string passes legacy's isNaN check but `new Date('4102444800000')` is invalid: 201 with expiresAt null, the row holds 'Invalid date'.
  { name: 'share: create with a numeric-string expiresAt', ...create({ ...valid, expiresAt: '4102444800000' }), as: 'admin', mutates: true, dbTables: ['mediaItemShares'], allow: createdAllow },
  { name: 'share: create as user (403)', ...create(valid), as: 'user' },
  { name: 'share: create as guest (403)', ...create(valid), as: 'guest' },
  { name: 'share: create as anon (401)', ...create(valid), as: 'anon' },
  { name: 'share: create, item already shared (409)', ...create({ ...valid, slug: 'other-slug', mediaItemId: fixtureShare.mediaItemId }), as: 'admin' },
  { name: 'share: create, slug in use (409)', ...create({ ...valid, slug: fixtureShare.slug }), as: 'admin' },
  { name: 'share: create, unknown book (404)', ...create({ ...valid, mediaItemId: unknown }), as: 'admin' },
  { name: 'share: create, unknown episode (404)', ...create({ ...valid, mediaItemType: 'podcastEpisode', mediaItemId: unknown }), as: 'admin' },
  { name: 'share: create, no expiresAt (400)', ...create({ ...valid, expiresAt: undefined }), as: 'admin' },
  { name: 'share: create, negative expiresAt (400)', ...create({ ...valid, expiresAt: -1 }), as: 'admin' },
  { name: 'share: create, non-numeric expiresAt (400)', ...create({ ...valid, expiresAt: 'soon' }), as: 'admin' },
  { name: 'share: create, null expiresAt (400)', ...create({ ...valid, expiresAt: null }), as: 'admin' },
  { name: 'share: create, blank slug (400)', ...create({ ...valid, slug: '  ' }), as: 'admin' },
  { name: 'share: create, numeric slug (400)', ...create({ ...valid, slug: 5 }), as: 'admin' },
  { name: 'share: create, no mediaItemId (400)', ...create({ ...valid, mediaItemId: undefined }), as: 'admin' },
  { name: 'share: create, bad media item type (400)', ...create({ ...valid, mediaItemType: 'podcast' }), as: 'admin' },
  { name: 'share: create, no body (400)', method: 'POST', path: '/api/share/mediaitem', as: 'admin' },

  // DELETE /share/mediaitem/:id
  { name: 'share: delete as admin', method: 'DELETE', path: `/api/share/mediaitem/${fixtureShare.id}`, as: 'admin', mutates: true, dbTables: ['mediaItemShares'] },
  { name: 'share: delete, unknown id (404)', method: 'DELETE', path: `/api/share/mediaitem/${unknown}`, as: 'admin' },
  { name: 'share: delete as user (403)', method: 'DELETE', path: `/api/share/mediaitem/${fixtureShare.id}`, as: 'user' },
  { name: 'share: delete as anon (401)', method: 'DELETE', path: `/api/share/mediaitem/${fixtureShare.id}`, as: 'anon' }
]
