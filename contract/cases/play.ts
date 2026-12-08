import { Database } from 'bun:sqlite'
import path from 'node:path'
import type { ContractCase } from '../src/types'

// Item and episode ids come from the committed fixture so a rebuilt fixture keeps the cases valid.
const db = new Database(path.resolve(import.meta.dir, '../fixtures/data/config/absdatabase.sqlite'), { readonly: true })
const itemOf = (title: string) =>
  db.query<{ id: string }, [string]>('SELECT li.id FROM libraryItems li LEFT JOIN books b ON b.id = li.mediaId LEFT JOIN podcasts p ON p.id = li.mediaId WHERE coalesce(b.title, p.title) = ?').get(title)!.id
const episodeOf = (title: string) => db.query<{ id: string }, [string]>('SELECT id FROM podcastEpisodes WHERE title = ?').get(title)!.id
const solo = itemOf('Book Solo') // one .m4b track; `user` has a finished progress on it
const book1 = itemOf('Book 1') // tag `adult`: hidden from `tagged`
const ebookOnly = itemOf('Ebook Only')
const podcast = itemOf('Fixture Podcast')
const ep1 = episodeOf('Episode One')
const ep2 = episodeOf('Episode Two')
const device = db.query<{ deviceId: string }, []>('SELECT deviceId FROM devices').get()!.deviceId // `user`'s fixture device: reused by deviceId
db.close()

const unknown = '00000000-0000-4000-8000-000000000000'
const supportedMimeTypes = ['audio/flac', 'audio/mpeg', 'audio/mp4', 'audio/ogg', 'audio/aac', 'audio/webm']
const playBody = { deviceInfo: { deviceId: device, clientName: 'contract', clientVersion: '2.39.0' }, mediaPlayer: 'html5', supportedMimeTypes }

// A session the server just made: its uuid and the clock at that moment differ per server.
const sessionAllow = [
  '/id', // uuidv4 per server
  '/startedAt', // Date.now() at start
  '/updatedAt', // Date.now() at start
  '/date', // today, from the server clock (differs only across midnight)
  '/dayOfWeek', // same as date
  '/serverVersion' // legacy's package.json says 2.38.0, this server is 2.39.0 (PORTING step 8)
]
// The same session row in the DB: fixture rows are 0..2, the new one is 3.
const sessionRowAllow = (row: number) => [
  `/playbackSessions/${row}/id`, // uuidv4 per server
  `/playbackSessions/${row}/createdAt`, // startedAt
  `/playbackSessions/${row}/updatedAt`, // Date.now() at the last listening update
  `/playbackSessions/${row}/date`, // server clock
  `/playbackSessions/${row}/dayOfWeek`, // server clock
  `/playbackSessions/${row}/serverVersion` // 2.38.0 vs 2.39.0
]
const soloProgressAllow = [
  '/mediaProgresses/1/updatedAt', // Sequelize sets now on save
  '/mediaProgresses/1/finishedAt' // Date.now() when legacy re-finishes it
]
const track = (sid: string, extra: Partial<ContractCase> = {}): ContractCase => ({ name: '', method: 'GET', path: `/public/session/{{var:${sid}}}/track/1`, as: 'anon', mutates: true, pairGroup: 'play', ...extra })

export const cases: ContractCase[] = [
  // Refused before a session exists (no state changes).
  { name: 'play: start, episode id on a book (400)', method: 'POST', path: `/api/items/${solo}/play/${ep1}`, as: 'user', body: playBody },
  { name: 'play: start, unknown episode (404)', method: 'POST', path: `/api/items/${podcast}/play/${unknown}`, as: 'user', body: playBody },
  { name: 'play: start, item without audio (404)', method: 'POST', path: `/api/items/${ebookOnly}/play`, as: 'user', body: playBody },
  { name: 'play: start, hidden item as tagged (403)', method: 'POST', path: `/api/items/${book1}/play`, as: 'tagged', body: playBody },
  { name: 'play: start, unknown item (404)', method: 'POST', path: `/api/items/${unknown}/play`, as: 'user', body: playBody },
  { name: 'play: get unknown open session (404)', method: 'GET', path: `/api/session/${unknown}`, as: 'user' },
  { name: 'play: track of unknown session (404)', method: 'GET', path: `/public/session/${unknown}/track/1`, as: 'anon' },
  { name: 'play: track index not a number (400)', method: 'GET', path: `/public/session/${unknown}/track/abc`, as: 'anon' },
  { name: 'play: sync unknown session (404)', method: 'POST', path: `/api/session/${unknown}/sync`, as: 'user', body: { currentTime: 1, timeListened: 1 } },
  { name: 'play: close unknown session (404)', method: 'POST', path: `/api/session/${unknown}/close`, as: 'user', body: { currentTime: 1, timeListened: 1 } },

  // One server pair: start, read, stream, sync, close.
  {
    name: 'play: start direct play on Book Solo as user (device reused by deviceId)',
    method: 'POST',
    path: `/api/items/${solo}/play`,
    as: 'user',
    body: playBody,
    mutates: true,
    pairGroup: 'play',
    capture: { sid: '/id' },
    dbTables: ['devices'],
    allow: [...sessionAllow, '/devices/0/updatedAt' /* Sequelize sets now on update */]
  },
  { name: 'play: get open session as owner', method: 'GET', path: '/api/session/{{var:sid}}', as: 'user', mutates: true, pairGroup: 'play', allow: sessionAllow },
  { name: 'play: get open session as admin', method: 'GET', path: '/api/session/{{var:sid}}', as: 'admin', mutates: true, pairGroup: 'play', allow: sessionAllow },
  { name: 'play: get open session of another user (403)', method: 'GET', path: '/api/session/{{var:sid}}', as: 'restricted', mutates: true, pairGroup: 'play' },
  { name: 'play: get open session as tagged (403)', method: 'GET', path: '/api/session/{{var:sid}}', as: 'tagged', mutates: true, pairGroup: 'play' },
  { name: 'play: get open session as guest (403)', method: 'GET', path: '/api/session/{{var:sid}}', as: 'guest', mutates: true, pairGroup: 'play' },
  track('sid', { name: 'play: public track 1 as anon' }),
  track('sid', { name: 'play: public track 1, Range bytes=0-99', headers: { range: 'bytes=0-99' } }),
  track('sid', { name: 'play: public track 1, Range bytes=100-', headers: { range: 'bytes=100-' } }),
  track('sid', { name: 'play: public track 1, mid-file range (seek)', headers: { range: 'bytes=7000-7999' } }),
  track('sid', { name: 'play: public track 1, Range past the end (416)', headers: { range: 'bytes=99999999-' } }),
  track('sid', { name: 'play: public track 1, stale If-Range', headers: { range: 'bytes=0-99', 'if-range': '"stale"' } }),
  track('sid', { name: 'play: public track 1, HEAD', method: 'HEAD' }),
  track('sid', { name: 'play: public track 2 of a one-track book (404)', path: '/public/session/{{var:sid}}/track/2' }),
  {
    name: 'play: sync currentTime and timeListened',
    method: 'POST',
    path: '/api/session/{{var:sid}}/sync',
    as: 'user',
    body: { currentTime: 2, timeListened: 5 },
    mutates: true,
    pairGroup: 'play',
    dbTables: ['playbackSessions', 'mediaProgresses'],
    allow: [...sessionRowAllow(3), ...soloProgressAllow]
  },
  { name: 'play: sync as another user (403)', method: 'POST', path: '/api/session/{{var:sid}}/sync', as: 'restricted', body: { currentTime: 1, timeListened: 1 }, mutates: true, pairGroup: 'play' },
  { name: 'play: close as another user (403)', method: 'POST', path: '/api/session/{{var:sid}}/close', as: 'restricted', body: { currentTime: 1, timeListened: 1 }, mutates: true, pairGroup: 'play' },
  {
    name: 'play: close with a body (sync, then close)',
    method: 'POST',
    path: '/api/session/{{var:sid}}/close',
    as: 'user',
    body: { currentTime: 3, timeListened: 2 },
    mutates: true,
    pairGroup: 'play',
    dbTables: ['playbackSessions', 'mediaProgresses'],
    allow: [...sessionRowAllow(3), ...soloProgressAllow]
  },
  track('sid', { name: 'play: public track of a closed session (404)' }),
  { name: 'play: get closed session (404)', method: 'GET', path: '/api/session/{{var:sid}}', as: 'user', mutates: true, pairGroup: 'play' },
  {
    name: 'play: start podcast episode as user',
    method: 'POST',
    path: `/api/items/${podcast}/play/${ep2}`,
    as: 'user',
    body: playBody,
    mutates: true,
    pairGroup: 'play',
    capture: { sid2: '/id' },
    allow: sessionAllow
  },
  track('sid2', { name: 'play: public episode track 0 (pre-2.21 index)', path: '/public/session/{{var:sid2}}/track/0' }),
  track('sid2', { name: 'play: public episode track 1' }),
  {
    name: 'play: close without a body (no listening time: not saved)',
    method: 'POST',
    path: '/api/session/{{var:sid2}}/close',
    as: 'user',
    mutates: true,
    pairGroup: 'play',
    dbTables: ['playbackSessions', 'mediaProgresses'],
    allow: [...sessionRowAllow(3), ...soloProgressAllow]
  },
  {
    name: 'play: start with forceDirectPlay and no supportedMimeTypes',
    method: 'POST',
    path: `/api/items/${solo}/play`,
    as: 'user',
    body: { deviceInfo: playBody.deviceInfo, forceDirectPlay: true },
    mutates: true,
    pairGroup: 'play',
    capture: { sid3: '/id' },
    allow: sessionAllow
  },
  {
    // Same device: legacy closes the open session first (not saved, it has no listening time).
    name: 'play: start again on the same device closes the open one',
    method: 'POST',
    path: `/api/items/${podcast}/play/${ep1}`,
    as: 'user',
    body: playBody,
    mutates: true,
    pairGroup: 'play',
    dbTables: ['playbackSessions'],
    allow: [...sessionAllow, ...sessionRowAllow(3)]
  },
  { name: 'play: session closed by the new start (404)', method: 'GET', path: '/api/session/{{var:sid3}}', as: 'user', mutates: true, pairGroup: 'play' },
  {
    // Book Solo is explicit (hidden from guest); Book 1 is not. No deviceId: a new device whose deviceId is its own id.
    name: 'play: start as guest',
    method: 'POST',
    path: `/api/items/${book1}/play`,
    as: 'guest',
    body: { deviceInfo: { clientName: 'contract', clientVersion: '2.39.0' }, mediaPlayer: 'html5', supportedMimeTypes },
    mutates: true,
    pairGroup: 'play',
    allow: [...sessionAllow, '/deviceInfo/id', '/deviceInfo/deviceId' /* the new device's uuid per server */]
  }
]
