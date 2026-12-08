import type { devices, playbackSessions } from '../db/schema'
import { stripAllTags } from '../lib/sanitize'
import type { StreamHandle } from '../ports'
import type { LibraryItemExpanded } from '../services/library-items'
import { libraryItemToOldJSONExpanded } from './library-item'

export type PlaybackSessionRow = typeof playbackSessions.$inferSelect
export type DeviceRow = typeof devices.$inferSelect
/** A `playbackSessions` row with its device, as legacy's `include: device` loads it. */
export type PlaybackSessionWithDevice = PlaybackSessionRow & { device: DeviceRow | null }

const DEVICE_KEYS = ['id', 'userId', 'deviceId', 'ipAddress', 'browserName', 'browserVersion', 'osName', 'osVersion', 'deviceType', 'clientVersion', 'manufacturer', 'model', 'sdkVersion', 'clientName', 'deviceName'] as const
/** Legacy `DeviceInfo.stringFields`: passed through `stripAllTags`, which turns a null into ''. */
const DEVICE_STRING_FIELDS: ReadonlySet<string> = new Set(['deviceId', 'clientVersion', 'manufacturer', 'model', 'sdkVersion', 'clientName', 'deviceName'])

/** Legacy `DeviceInfo.toJSON()`: the keys that have a value, in legacy order. */
export type DeviceInfoJson = Partial<Record<(typeof DEVICE_KEYS)[number], string>>

/** Legacy `objects/PlaybackSession`: a session as the server holds it (open sessions in memory, closed ones from the DB). */
export interface OpenPlaybackSession {
  id: string
  userId: string | null
  libraryId: string | null
  libraryItemId: string | null
  bookId: string | null
  episodeId: string | null
  mediaType: string
  mediaMetadata: unknown
  chapters: Array<Record<string, unknown>>
  displayTitle: string
  displayAuthor: string
  coverPath: string | null
  duration: number | null
  playMethod: number | null
  mediaPlayer: string | null
  deviceInfo: DeviceInfoJson | null
  serverVersion: string | null
  date: string | null
  dayOfWeek: string | null
  timeListening: number | null
  startTime: number
  currentTime: number
  startedAt: number
  updatedAt: number
  // Not saved in the DB.
  lastSave: number
  audioTracks: Array<Record<string, unknown>>
  stream: StreamHandle | null
  /** Share sessions only. */
  shareSessionId: string | null
  mediaItemShareId: string | null
  coverAspectRatio: number | null
}

/** `new DeviceInfo(fields).toJSON()`. */
function deviceInfoJson(fields: Record<string, unknown> | null): DeviceInfoJson {
  const json: Record<string, unknown> = {}
  for (const key of DEVICE_KEYS) {
    if (fields?.[key] === undefined) continue
    const value = DEVICE_STRING_FIELDS.has(key) ? stripAllTags(fields[key]) : fields[key]
    if (value !== null) json[key] = value
  }
  return json as DeviceInfoJson
}

/** Legacy `Device.getOldDevice`. */
function oldDevice(device: DeviceRow): Record<string, unknown> {
  const extra = device.extraData as Record<string, string | undefined>
  const android = device.clientName === 'Abs Android'
  return {
    id: device.id,
    deviceId: device.deviceId,
    userId: device.userId,
    ipAddress: device.ipAddress,
    browserName: extra.browserName || null,
    browserVersion: android ? null : device.deviceVersion || null,
    osName: extra.osName || null,
    osVersion: extra.osVersion || null,
    clientVersion: device.clientVersion || null,
    manufacturer: extra.manufacturer || null,
    model: extra.model || null,
    sdkVersion: android ? device.deviceVersion || null : null,
    deviceName: device.deviceName,
    clientName: device.clientName
  }
}

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
const pad = (n: number) => String(n).padStart(2, '0')
/** Legacy ids from before the UUID migration are not kept. */
const oldId = (id: string | null, ...prefixes: string[]) => (id && prefixes.some((p) => id.startsWith(p)) ? null : id)

/** Legacy `PlaybackSession.getOldPlaybackSession` (`models/PlaybackSession.js`) through the `objects/PlaybackSession` constructor. */
export function playbackSessionFromRow(row: PlaybackSessionWithDevice): OpenPlaybackSession {
  const isPodcastEpisode = row.mediaItemType === 'podcastEpisode'
  const extra = row.extraData as { libraryItemId?: string } | null
  const startedAt = row.createdAt.valueOf()
  const updatedAt = row.updatedAt.valueOf() || startedAt
  let { date, dayOfWeek } = row
  // Local playback sessions don't set the date: legacy takes it from updatedAt, in server local time.
  if (!date && updatedAt) {
    const d = new Date(updatedAt)
    date = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
    dayOfWeek = DAYS[d.getDay()]!
  }
  return {
    id: row.id,
    userId: row.userId,
    libraryId: oldId(row.libraryId || null, 'lib_'),
    libraryItemId: oldId(extra?.libraryItemId || null, 'li_', 'local_'),
    bookId: (isPodcastEpisode ? null : row.mediaItemId) || null,
    episodeId: oldId(isPodcastEpisode ? row.mediaItemId : null, 'ep_', 'local_'),
    mediaType: isPodcastEpisode ? 'podcast' : 'book',
    mediaMetadata: row.mediaMetadata,
    chapters: [],
    displayTitle: row.displayTitle || '',
    displayAuthor: row.displayAuthor || '',
    coverPath: row.coverPath,
    duration: row.duration,
    playMethod: row.playMethod,
    mediaPlayer: row.mediaPlayer || null,
    // Built twice like legacy: `getOldDevice` makes a DeviceInfo, the session constructor copies it through `toJSON`.
    deviceInfo: deviceInfoJson(deviceInfoJson(row.device ? oldDevice(row.device) : null)),
    serverVersion: row.serverVersion,
    date,
    dayOfWeek,
    timeListening: row.timeListening || null,
    startTime: row.startTime || 0,
    currentTime: row.currentTime || 0,
    startedAt,
    updatedAt,
    lastSave: 0,
    audioTracks: [],
    stream: null,
    shareSessionId: null,
    mediaItemShareId: null,
    coverAspectRatio: null
  }
}

/** Legacy `PlaybackSession.toJSON`. */
export function playbackSessionToJSON(session: OpenPlaybackSession) {
  return {
    id: session.id,
    userId: session.userId,
    libraryId: session.libraryId,
    libraryItemId: session.libraryItemId,
    bookId: session.bookId,
    episodeId: session.episodeId,
    mediaType: session.mediaType,
    mediaMetadata: structuredClone(session.mediaMetadata),
    chapters: (session.chapters || []).map((c) => ({ ...c })),
    displayTitle: session.displayTitle,
    displayAuthor: session.displayAuthor,
    coverPath: session.coverPath,
    duration: session.duration,
    playMethod: session.playMethod,
    mediaPlayer: session.mediaPlayer,
    deviceInfo: session.deviceInfo ? { ...session.deviceInfo } : null,
    serverVersion: session.serverVersion,
    date: session.date,
    dayOfWeek: session.dayOfWeek,
    timeListening: session.timeListening,
    startTime: session.startTime,
    currentTime: session.currentTime,
    startedAt: session.startedAt,
    updatedAt: session.updatedAt
  }
}

/** What legacy sends for a stored session: `getOldPlaybackSession(row).toJSON()` (`/me/listening-sessions`, `/sessions`, ...). */
export const playbackSessionToOldJSON = (row: PlaybackSessionWithDevice) => playbackSessionToJSON(playbackSessionFromRow(row))

/** Legacy `PlaybackSession.toJSONForClient`. */
export function playbackSessionToJSONForClient(session: OpenPlaybackSession, libraryItem?: LibraryItemExpanded) {
  return {
    ...playbackSessionToJSON(session),
    audioTracks: session.audioTracks.map((at) => ({ ...at })),
    libraryItem: libraryItem ? libraryItemToOldJSONExpanded(libraryItem) : null,
    // Share sessions only; `undefined` drops the key from the JSON.
    coverAspectRatio: session.coverAspectRatio !== null ? session.coverAspectRatio : undefined
  }
}
