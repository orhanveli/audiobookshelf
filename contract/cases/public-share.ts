import { Database } from 'bun:sqlite'
import path from 'node:path'
import type { ContractCase } from '../src/types'

// Public share routes: no auth, the `share_session_id` cookie is the credential. The harness compares cookie names and flags,
// not values, and each server's own session id is captured from the body (`playbackSession.deviceInfo.deviceId`).
const db = new Database(path.resolve(import.meta.dir, '../fixtures/data/config/absdatabase.sqlite'), { readonly: true })
const fixtureShare = db.query<{ slug: string }, []>('SELECT slug FROM mediaItemShares').get()! // Book 1: two mp3 files, no cover, downloadable
const soloBook = db.query<{ id: string }, []>("SELECT id FROM books WHERE title = 'Book Solo'").get()!.id // one m4b and a cover
const ep1 = db.query<{ id: string }, []>("SELECT id FROM podcastEpisodes WHERE title = 'Episode One'").get()!.id
db.close()

const slug = fixtureShare.slug
const cookie = { Cookie: 'share_session_id={{var:sid}}' }
// The share session a GET opens: ids, clock values and the device made up per server.
const sessionAllow = [
  '/playbackSession/id', // uuidv4 per server
  '/playbackSession/startedAt', // Date.now()
  '/playbackSession/updatedAt', // Date.now()
  '/playbackSession/date', // server clock
  '/playbackSession/dayOfWeek', // server clock
  '/playbackSession/serverVersion', // 2.38.0 vs 2.39.0
  '/playbackSession/deviceInfo/id', // the new device's uuidv4
  '/playbackSession/deviceInfo/deviceId', // the share session id (uuidv4 per server)
  '/playbackSession/deviceInfo/clientVersion' // defaults to the server version: 2.38.0 vs 2.39.0
]
const open = (name: string, s = slug, allow = sessionAllow) => ({ name, method: 'GET' as const, path: `/public/share/${s}`, as: 'anon' as const, mutates: true, capture: { sid: '/playbackSession/deviceInfo/deviceId' }, allow })
// A share created in `setup`: its id and timestamps are made up per server.
const createdShareAllow = [...sessionAllow, '/id' /* uuidv4 per server */, '/createdAt' /* now */, '/updatedAt' /* now */]
const shareSolo = { method: 'POST' as const, path: '/api/share/mediaitem', as: 'admin' as const, body: { slug: 'solo-share', expiresAt: 0, mediaItemType: 'book', mediaItemId: soloBook, isDownloadable: true } }
const shareEpisode = { method: 'POST' as const, path: '/api/share/mediaitem', as: 'admin' as const, body: { slug: 'episode-share', expiresAt: 0, mediaItemType: 'podcastEpisode', mediaItemId: ep1 } }
const shareNoDownload = { method: 'POST' as const, path: '/api/share/mediaitem', as: 'admin' as const, body: { slug: 'solo-share', expiresAt: 0, mediaItemType: 'book', mediaItemId: soloBook, isDownloadable: false } }

export const cases: ContractCase[] = [
  // Without the cookie every sub-route is a 404, before the slug is looked up.
  { name: 'public: share track without cookie (404)', method: 'GET', path: `/public/share/${slug}/track/1`, as: 'anon' },
  { name: 'public: share cover without cookie (404)', method: 'GET', path: `/public/share/${slug}/cover`, as: 'anon' },
  { name: 'public: share download without cookie (404)', method: 'GET', path: `/public/share/${slug}/download`, as: 'anon' },
  { name: 'public: share progress without cookie (404)', method: 'PATCH', path: `/public/share/${slug}/progress`, as: 'anon', body: { currentTime: 1 } },
  { name: 'public: share unknown slug (404)', method: 'GET', path: '/public/share/no-such-share', as: 'anon' },
  // A cookie for a session the server does not have.
  { name: 'public: share track, unknown session (404)', method: 'GET', path: `/public/share/${slug}/track/1`, as: 'anon', headers: { Cookie: 'share_session_id=00000000-0000-4000-8000-000000000000' } },
  { name: 'public: share track, unknown slug with cookie (404)', method: 'GET', path: '/public/share/no-such-share/track/1', as: 'anon', headers: { Cookie: 'share_session_id=00000000-0000-4000-8000-000000000000' } },

  // The fixture share (Book 1): open a session, then use it with the cookie.
  { ...open('public: share open as anon'), pairGroup: 'public-share' },
  { name: 'public: share open again with the cookie', method: 'GET', path: `/public/share/${slug}?t=2`, as: 'anon', headers: cookie, mutates: true, pairGroup: 'public-share', allow: sessionAllow },
  { name: 'public: share track 1 (Range)', method: 'GET', path: `/public/share/${slug}/track/1`, as: 'anon', headers: { ...cookie, Range: 'bytes=0-99' }, mutates: true, pairGroup: 'public-share' },
  { name: 'public: share track 2', method: 'GET', path: `/public/share/${slug}/track/2`, as: 'anon', headers: cookie, mutates: true, pairGroup: 'public-share' },
  { name: 'public: share unknown track (404)', method: 'GET', path: `/public/share/${slug}/track/9`, as: 'anon', headers: cookie, mutates: true, pairGroup: 'public-share' },
  { name: 'public: share cover, item has none (404)', method: 'GET', path: `/public/share/${slug}/cover`, as: 'anon', headers: cookie, mutates: true, pairGroup: 'public-share' },
  { name: 'public: share download (zip of two files)', method: 'GET', path: `/public/share/${slug}/download`, as: 'anon', headers: cookie, mutates: true, pairGroup: 'public-share' },
  { name: 'public: share progress', method: 'PATCH', path: `/public/share/${slug}/progress`, as: 'anon', headers: cookie, body: { currentTime: 3 }, mutates: true, pairGroup: 'public-share' },
  { name: 'public: share progress, bad currentTime (400)', method: 'PATCH', path: `/public/share/${slug}/progress`, as: 'anon', headers: cookie, body: { currentTime: 'x' }, mutates: true, pairGroup: 'public-share' },
  { name: 'public: share progress, negative currentTime (400)', method: 'PATCH', path: `/public/share/${slug}/progress`, as: 'anon', headers: cookie, body: { currentTime: -1 }, mutates: true, pairGroup: 'public-share' },
  { name: 'public: share progress, no body (400)', method: 'PATCH', path: `/public/share/${slug}/progress`, as: 'anon', headers: cookie, mutates: true, pairGroup: 'public-share' },
  // The progress above shows up as the session's currentTime when the share is opened again.
  { name: 'public: share open after progress', method: 'GET', path: `/public/share/${slug}`, as: 'anon', headers: cookie, mutates: true, pairGroup: 'public-share', allow: sessionAllow },

  // A cookie that is not a v4 uuid is cleared, then reused as the new session id (legacy sets both cookies).
  { name: 'public: share open with a non-uuid cookie', method: 'GET', path: `/public/share/${slug}`, as: 'anon', headers: { Cookie: 'share_session_id=not-a-uuid' }, mutates: true, allow: sessionAllow },
  // A valid v4 uuid the server does not know is kept.
  { name: 'public: share open with an unknown uuid cookie', method: 'GET', path: `/public/share/${slug}`, as: 'anon', headers: { Cookie: 'share_session_id=00000000-0000-4000-8000-000000000000' }, mutates: true, allow: sessionAllow },

  // A second share (Book Solo: one m4b and a cover) created in setup; the session moves from the fixture share to it.
  { ...open('public: share solo open', 'solo-share', createdShareAllow), setup: [shareSolo], pairGroup: 'public-share-solo' },
  { name: 'public: share solo cover', method: 'GET', path: '/public/share/solo-share/cover', as: 'anon', headers: cookie, mutates: true, pairGroup: 'public-share-solo' },
  { name: 'public: share solo download (zip)', method: 'GET', path: '/public/share/solo-share/download', as: 'anon', headers: cookie, mutates: true, pairGroup: 'public-share-solo' },
  { name: 'public: share solo track on the fixture share (404)', method: 'GET', path: `/public/share/${slug}/track/1`, as: 'anon', headers: cookie, mutates: true, pairGroup: 'public-share-solo' },
  // Same cookie, other share: the open session is closed and a new one opened for this share.
  { name: 'public: share fixture opened with the solo cookie', method: 'GET', path: `/public/share/${slug}`, as: 'anon', headers: cookie, mutates: true, pairGroup: 'public-share-solo', allow: sessionAllow },
  { name: 'public: share solo track after the switch (404)', method: 'GET', path: '/public/share/solo-share/track/1', as: 'anon', headers: cookie, mutates: true, pairGroup: 'public-share-solo' },

  // Download not allowed on the share: 403 before the session check.
  { ...open('public: share no-download open', 'solo-share', createdShareAllow), setup: [shareNoDownload], pairGroup: 'public-share-nodl' },
  { name: 'public: share no-download download (403)', method: 'GET', path: '/public/share/solo-share/download', as: 'anon', headers: cookie, mutates: true, pairGroup: 'public-share-nodl' },

  // isDownloadable sent as the string 'false' is stored as false: the download is refused (403), as in legacy.
  { ...open('public: share string-false open', 'solo-share', createdShareAllow), setup: [{ ...shareNoDownload, body: { ...shareNoDownload.body, isDownloadable: 'false' } }], pairGroup: 'public-share-strfalse' },
  { name: "public: share string-false download (403)", method: 'GET', path: '/public/share/solo-share/download', as: 'anon', headers: cookie, mutates: true, pairGroup: 'public-share-strfalse' },

  // Legacy only resolves book shares: a podcast episode share is 404.
  { name: 'public: share podcast episode (404)', method: 'GET', path: '/public/share/episode-share', as: 'anon', setup: [shareEpisode], mutates: true }
]
