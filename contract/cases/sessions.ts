import { Database } from 'bun:sqlite'
import path from 'node:path'
import type { Actor, ContractCase } from '../src/types'

// Ids come from the committed fixture so a rebuilt fixture keeps the cases valid.
const db = new Database(path.resolve(import.meta.dir, '../fixtures/data/config/absdatabase.sqlite'), { readonly: true })
const userId = db.query<{ id: string }, []>("SELECT id FROM users WHERE username = 'user'").get()!.id
const sessionIds = db.query<{ id: string }, []>('SELECT id FROM playbackSessions ORDER BY rowid').all().map((r) => r.id) // `user`'s three closed sessions
const itemOf = (title: string) => db.query<{ id: string }, [string]>('SELECT li.id FROM libraryItems li JOIN books b ON b.id = li.mediaId WHERE b.title = ?').get(title)!.id
const book1 = itemOf('Book 1') // `user` has an unfinished progress on it
const solo = itemOf('Book Solo')
const podcast = db.query<{ id: string }, []>('SELECT li.id FROM libraryItems li JOIN podcasts p ON p.id = li.mediaId').get()!.id
const ep1 = db.query<{ id: string }, []>("SELECT id FROM podcastEpisodes WHERE title = 'Episode One'").get()!.id
const device = db.query<{ deviceId: string }, []>('SELECT deviceId FROM devices').get()!.deviceId
db.close()

const unknown = '00000000-0000-4000-8000-000000000000'
const nonAdmins: Actor[] = ['user', 'restricted', 'guest', 'tagged']
const admins: Actor[] = ['root', 'apikey']

// A local (offline) session as the mobile apps send it: an old `play_local_` id that the server maps to a new uuid.
const localSession = {
  id: 'play_local_contract_1',
  libraryItemId: book1,
  episodeId: null,
  mediaType: 'book',
  displayTitle: '',
  displayAuthor: '',
  duration: 6.112654,
  playMethod: 3,
  mediaPlayer: 'exoplayer',
  timeListening: 30,
  startTime: 0,
  currentTime: 5,
  startedAt: 1796760000000,
  updatedAt: 1796760030000,
  deviceInfo: { deviceId: 'contract-local-device', manufacturer: 'Contract', model: 'Phone', sdkVersion: 34, clientVersion: '0.9.80' }
}
const newDeviceAllow = ['/devices/1/id' /* uuidv4 per server */, '/devices/1/createdAt' /* now */, '/devices/1/updatedAt' /* now */]
const finishedAllow = ['/mediaProgresses/0/finishedAt' /* Date.now() when the synced time finishes Book 1 */]
const newLocalRowAllow = [
  '/playbackSessions/3/id', // uuidv4 the server maps play_local_… to
  '/playbackSessions/3/deviceId', // the new device's uuid
  '/playbackSessions/3/serverVersion' // legacy's package.json says 2.38.0, this server is 2.39.0
]
// The open session a setup request started.
const openSessionAllow = (prefix: string) => [
  `${prefix}/id`, // uuidv4 per server
  `${prefix}/startedAt`, // Date.now() at start
  `${prefix}/updatedAt`, // Date.now() at start
  `${prefix}/date`, // server clock
  `${prefix}/dayOfWeek`, // server clock
  `${prefix}/serverVersion` // 2.38.0 vs 2.39.0
]
const startSolo = { method: 'POST' as const, path: `/api/items/${solo}/play`, as: 'user' as const, body: { deviceInfo: { deviceId: device, clientVersion: '2.39.0' }, mediaPlayer: 'html5', supportedMimeTypes: ['audio/mp4'] } }

export const cases: ContractCase[] = [
  // GET /sessions: admins only (404 for everyone else, not 403).
  { name: 'sessions: list as admin', method: 'GET', path: '/api/sessions', as: 'admin' },
  { name: 'sessions: list as root', method: 'GET', path: '/api/sessions', as: 'root' },
  { name: 'sessions: list as apikey', method: 'GET', path: '/api/sessions', as: 'apikey' },
  { name: 'sessions: list for a user, paged and sorted desc', method: 'GET', path: `/api/sessions?user=${userId}&itemsPerPage=2&page=1&sort=timeListening&desc=1`, as: 'admin' },
  { name: 'sessions: list sorted by displayTitle asc', method: 'GET', path: '/api/sessions?sort=displayTitle&itemsPerPage=2', as: 'admin' },
  { name: 'sessions: list, invalid user/sort/itemsPerPage/page fall back', method: 'GET', path: '/api/sessions?user=nope&sort=bogus&itemsPerPage=0&page=-1', as: 'admin' },
  { name: 'sessions: list, non-numeric itemsPerPage and page', method: 'GET', path: '/api/sessions?itemsPerPage=abc&page=xyz', as: 'admin' },
  { name: 'sessions: list for an unknown user (empty)', method: 'GET', path: `/api/sessions?user=${unknown}`, as: 'admin' },
  ...nonAdmins.map((as): ContractCase => ({ name: `sessions: list as ${as} (404)`, method: 'GET', path: '/api/sessions', as })),
  { name: 'sessions: list as anon (401)', method: 'GET', path: '/api/sessions', as: 'anon' },

  // GET /sessions/open
  { name: 'sessions: open as admin, nothing open', method: 'GET', path: '/api/sessions/open', as: 'admin' },
  ...admins.map((as): ContractCase => ({ name: `sessions: open as ${as}, nothing open`, method: 'GET', path: '/api/sessions/open', as })),
  ...nonAdmins.map((as): ContractCase => ({ name: `sessions: open as ${as} (404)`, method: 'GET', path: '/api/sessions/open', as })),
  { name: 'sessions: open as anon (401)', method: 'GET', path: '/api/sessions/open', as: 'anon' },
  { name: 'sessions: open as admin with an open session', method: 'GET', path: '/api/sessions/open', as: 'admin', setup: [startSolo], allow: openSessionAllow('/sessions/0') },

  // GET /users/online
  { name: 'sessions: users online as admin, nothing open', method: 'GET', path: '/api/users/online', as: 'admin' },
  { name: 'sessions: users online as admin with an open session', method: 'GET', path: '/api/users/online', as: 'admin', setup: [startSolo], allow: openSessionAllow('/openSessions/0') },
  ...admins.map((as): ContractCase => ({ name: `sessions: users online as ${as}, nothing open`, method: 'GET', path: '/api/users/online', as })),
  ...nonAdmins.map((as): ContractCase => ({ name: `sessions: users online as ${as} (403)`, method: 'GET', path: '/api/users/online', as })),
  { name: 'sessions: users online as anon (401)', method: 'GET', path: '/api/users/online', as: 'anon' },

  // DELETE /sessions/:id: the session (404), owner or admin (403), then the delete permission (403).
  { name: 'sessions: delete unknown (404)', method: 'DELETE', path: `/api/sessions/${unknown}`, as: 'root' },
  { name: 'sessions: delete not a uuid (404)', method: 'DELETE', path: '/api/sessions/nope', as: 'root' },
  { name: "sessions: delete another user's session (403)", method: 'DELETE', path: `/api/sessions/${sessionIds[0]}`, as: 'restricted' },
  { name: 'sessions: delete own session without delete permission (403)', method: 'DELETE', path: `/api/sessions/${sessionIds[0]}`, as: 'user' },
  { name: 'sessions: delete as admin without delete permission (403)', method: 'DELETE', path: `/api/sessions/${sessionIds[0]}`, as: 'admin' },
  { name: 'sessions: delete as root', method: 'DELETE', path: `/api/sessions/${sessionIds[0]}`, as: 'root', mutates: true, dbTables: ['playbackSessions'] },

  // POST /sessions/batch/delete
  { name: 'sessions: batch delete as admin', method: 'POST', path: '/api/sessions/batch/delete', as: 'admin', body: { sessions: [sessionIds[1], sessionIds[2], unknown] }, mutates: true, dbTables: ['playbackSessions'] },
  { name: 'sessions: batch delete as user (403)', method: 'POST', path: '/api/sessions/batch/delete', as: 'user', body: { sessions: [sessionIds[1]] } },
  { name: 'sessions: batch delete, empty array (400)', method: 'POST', path: '/api/sessions/batch/delete', as: 'admin', body: { sessions: [] } },
  { name: 'sessions: batch delete, no body (400)', method: 'POST', path: '/api/sessions/batch/delete', as: 'admin' },
  { name: 'sessions: batch delete, not a uuid (400)', method: 'POST', path: '/api/sessions/batch/delete', as: 'admin', body: { sessions: [sessionIds[1], 'nope'] } },
  { name: 'sessions: batch delete, a string (400)', method: 'POST', path: '/api/sessions/batch/delete', as: 'admin', body: { sessions: sessionIds[1] } },

  // POST /session/local and /session/local-all (offline listening synced later).
  {
    name: 'sessions: local, new play_local_ session (new device, progress updated)',
    method: 'POST',
    path: '/api/session/local',
    as: 'user',
    body: localSession,
    mutates: true,
    pairGroup: 'local',
    dbTables: ['playbackSessions', 'devices', 'mediaProgresses'],
    allow: [...newDeviceAllow, ...newLocalRowAllow, ...finishedAllow]
  },
  {
    // The same play_local_ id maps to the same uuid: this time the stored session is updated.
    name: 'sessions: local, same play_local_ id again updates the stored session',
    method: 'POST',
    path: '/api/session/local',
    as: 'user',
    body: { ...localSession, timeListening: 45, currentTime: 6, updatedAt: 1796760045000 },
    mutates: true,
    pairGroup: 'local',
    dbTables: ['playbackSessions', 'devices', 'mediaProgresses'],
    allow: [...newDeviceAllow, ...newLocalRowAllow, ...finishedAllow]
  },
  {
    // Older than the stored progress: the session is saved, the progress is not touched.
    name: 'sessions: local, existing session with an old updatedAt',
    method: 'POST',
    path: '/api/session/local',
    as: 'user',
    body: { ...localSession, id: sessionIds[0], timeListening: 9, currentTime: 1, updatedAt: 1700000000000 },
    mutates: true,
    dbTables: ['playbackSessions', 'mediaProgresses']
  },
  {
    name: 'sessions: local, new podcast episode session',
    method: 'POST',
    path: '/api/session/local',
    as: 'user',
    body: { ...localSession, id: 'play_local_contract_ep', libraryItemId: podcast, episodeId: ep1, mediaType: 'podcast', duration: 0 },
    mutates: true,
    dbTables: ['playbackSessions', 'devices', 'mediaProgresses'],
    allow: [...newDeviceAllow, ...newLocalRowAllow]
  },
  { name: 'sessions: local, podcast without that episode (500)', method: 'POST', path: '/api/session/local', as: 'user', body: { ...localSession, libraryItemId: podcast, episodeId: unknown, mediaType: 'podcast' }, mutates: true, dbTables: ['playbackSessions', 'mediaProgresses'] },
  { name: 'sessions: local, unknown item (500)', method: 'POST', path: '/api/session/local', as: 'user', body: { ...localSession, libraryItemId: unknown }, mutates: true, dbTables: ['playbackSessions', 'mediaProgresses'] },
  {
    name: 'sessions: local-all, one new session and one unknown item',
    method: 'POST',
    path: '/api/session/local-all',
    as: 'user',
    body: { deviceInfo: localSession.deviceInfo, sessions: [{ ...localSession, id: 'play_local_contract_2', deviceInfo: undefined }, { ...localSession, id: 'play_local_contract_3', libraryItemId: unknown, deviceInfo: undefined }] },
    mutates: true,
    dbTables: ['playbackSessions', 'devices', 'mediaProgresses'],
    allow: ['/results/0/id' /* uuidv4 the server maps play_local_… to */, ...newDeviceAllow, ...newLocalRowAllow, ...finishedAllow]
  },
  { name: 'sessions: local-all, no sessions', method: 'POST', path: '/api/session/local-all', as: 'user', body: {}, mutates: true, dbTables: ['playbackSessions', 'devices'], allow: [...newDeviceAllow, '/devices/1/deviceId' /* no client deviceId: the new device's own uuid */, '/devices/1/clientVersion' /* no client version: the server's, 2.38.0 vs 2.39.0 */] }
]
