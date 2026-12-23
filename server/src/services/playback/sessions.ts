import { eq, lte } from 'drizzle-orm'
import { checkCanAccessLibraryItem } from '../../auth/item-access'
import type { Db } from '../../db'
import type { ChapterObject } from '../../db/json-types'
import { libraries, playbackSessions, type UserRow } from '../../db/schema'
import { logger } from '../../lib/logger'
import type { Plan3Ports, StreamHandle } from '../../ports'
import { bookHasAudioTracks, bookIncludedAudioFiles, bookOldMetadataToJSON, bookTracklist, bookAuthorName } from '../../serializers/book'
import { audioTrackFromStream } from '../../serializers/files'
import { mediaProgressToOldJSON } from '../../serializers/media-progress'
import { playbackSessionToJSONForClient, type OpenPlaybackSession } from '../../serializers/playback-session'
import { podcastEpisodeAudioTrack, podcastEpisodeDuration, podcastOldMetadataToJSON } from '../../serializers/podcast'
import { SERVER_VERSION } from '../../version'
import { isPodcastMedia, type LibraryItemExpanded, type LibraryItemService } from '../library-items'
import { createUpdateMediaProgress, findMediaProgress } from '../media-progress'
import { getStoredSession } from './session-admin'
import type { AuthedUser, ClientInfo } from '../tokens'
import { deviceDescription, deviceInfoToJSON, getDeviceInfo, type DeviceInfoFields } from './devices'

// Legacy `managers/PlaybackSessionManager.js` and `objects/PlaybackSession.js`.

/** Legacy `PlayMethod` (`utils/constants.js`). */
export const PlayMethod = { DIRECTPLAY: 0, DIRECTSTREAM: 1, TRANSCODE: 2, LOCAL: 3 } as const

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
const pad = (n: number) => String(n).padStart(2, '0')
/** `date.format(d, 'YYYY-MM-DD')` and `date.format(d, 'dddd')`, server local time. */
const dateParts = (d = new Date()) => ({ date: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`, dayOfWeek: DAYS[d.getDay()]! })

const findEpisode = (item: LibraryItemExpanded, episodeId: string | null) => (isPodcastMedia(item.media) ? item.media.podcastEpisodes.find((ep) => ep.id === episodeId) : undefined)

/** Legacy `LibraryItem.hasAudioTracks` (`Book.hasAudioTracks`, `Podcast.hasMediaFiles`). */
export const itemHasAudioTracks = (item: LibraryItemExpanded): boolean => (isPodcastMedia(item.media) ? !!item.media.podcastEpisodes?.length : bookHasAudioTracks(item.media))

/** Legacy `Book.checkCanDirectPlay` / `Podcast.checkCanDirectPlay`. */
function canDirectPlay(item: LibraryItemExpanded, supportedMimeTypes: unknown, episodeId: string | null): boolean {
  const label = isPodcastMedia(item.media) ? 'Podcast' : 'Book'
  if (!Array.isArray(supportedMimeTypes)) {
    logger.error(`[${label}] checkCanDirectPlay: supportedMimeTypes is not an array`, supportedMimeTypes)
    return false
  }
  if (!isPodcastMedia(item.media)) return bookIncludedAudioFiles(item.media).every((af) => supportedMimeTypes.includes(af.mimeType))
  const episode = findEpisode(item, episodeId)
  if (!episode) {
    logger.error(`[Podcast] checkCanDirectPlay: episode not found`, episodeId)
    return false
  }
  return supportedMimeTypes.includes(episode.audioFile!.mimeType)
}

/** Legacy `LibraryItem.getTrackList(episodeId)`: tracks in legacy's JSON shape (the audio file plus title, offsets and URL). */
export function trackList(item: LibraryItemExpanded, episodeId: string | null): Array<Record<string, unknown>> {
  if (!isPodcastMedia(item.media)) return bookTracklist(item.media, item.id)
  const episode = findEpisode(item, episodeId)
  if (!episode) {
    logger.error(`[Podcast] getTracklist: episode not found`, episodeId)
    return []
  }
  return [podcastEpisodeAudioTrack(episode, item.id)]
}

/** The per-media getters `PlaybackSession.setData` reads (`getChapters`, `getPlaybackTitle`, `getPlaybackAuthor`, `getPlaybackDuration`). */
function playbackMedia(item: LibraryItemExpanded, episodeId: string | null): { metadata: unknown; chapters: ChapterObject[]; title: string; author: string; duration: number | null } {
  const media = item.media
  if (!isPodcastMedia(media)) {
    // `title` is never null for a scanned book; kept as stored, like legacy.
    return { metadata: bookOldMetadataToJSON(media), chapters: structuredClone(media.chapters) || [], title: media.title as string, author: bookAuthorName(media), duration: media.duration }
  }
  const episode = findEpisode(item, episodeId)
  if (!episode) {
    for (const getter of ['getChapters', 'getPlaybackTitle', 'getPlaybackDuration']) logger.error(`[Podcast] ${getter}: episode not found`, episodeId)
  }
  return {
    metadata: podcastOldMetadataToJSON(media),
    chapters: (episode && structuredClone(episode.chapters)) || [],
    title: episode ? (episode.title as string) : '',
    // A podcast without an author gives a null displayAuthor on an open session, as in legacy (the DB row reads back as '').
    author: media.author as string,
    duration: episode ? podcastEpisodeDuration(episode) : 0
  }
}

/** Legacy `media.getPlaybackDuration(episodeId)` alone (local sync). */
function playbackDuration(item: LibraryItemExpanded, episodeId: string | null): number | null {
  if (!isPodcastMedia(item.media)) return item.media.duration
  const episode = findEpisode(item, episodeId)
  if (!episode) {
    logger.error(`[Podcast] getPlaybackDuration: episode not found`, episodeId)
    return 0
  }
  return podcastEpisodeDuration(episode)
}

/** Legacy `new PlaybackSession()` + `setData(libraryItem, userId, mediaPlayer, deviceInfo, startTime, episodeId)`. */
export function newPlaybackSession(item: LibraryItemExpanded, userId: string | null, mediaPlayer: string, deviceInfo: DeviceInfoFields, startTime: number, episodeId: string | null = null): OpenPlaybackSession {
  const media = playbackMedia(item, episodeId)
  const now = Date.now()
  return {
    id: crypto.randomUUID(),
    userId,
    libraryId: item.libraryId,
    libraryItemId: item.id,
    bookId: episodeId ? null : item.media.id,
    episodeId,
    mediaType: item.mediaType!,
    mediaMetadata: media.metadata,
    chapters: media.chapters as unknown as Array<Record<string, unknown>>, // plain chapter objects
    displayTitle: media.title,
    displayAuthor: media.author,
    coverPath: item.media.coverPath,
    duration: media.duration,
    playMethod: null,
    mediaPlayer,
    deviceInfo: deviceInfoToJSON(deviceInfo),
    serverVersion: SERVER_VERSION,
    ...dateParts(),
    timeListening: 0,
    startTime,
    currentTime: startTime,
    startedAt: now,
    updatedAt: now,
    lastSave: 0,
    audioTracks: [],
    stream: null,
    shareSessionId: null,
    mediaItemShareId: null,
    coverAspectRatio: null
  }
}

/** Legacy `User.toJSONForPublic(sessions)`: the `user_stream_update` payload. */
export function userToJSONForPublic(user: UserRow, sessions: OpenPlaybackSession[]) {
  const session = sessions.find((s) => s.userId === user.id)
  return {
    id: user.id,
    username: user.username,
    type: user.type,
    session: session ? playbackSessionToJSONForClient(session) : null,
    lastSeen: user.lastSeen?.valueOf() || null,
    createdAt: user.createdAt.valueOf()
  }
}

/** Legacy `PlaybackSession.progress`: 0..1. */
const sessionProgress = (s: OpenPlaybackSession) => (s.duration ? Math.max(0, Math.min(s.currentTime / s.duration, 1)) : 0)

/** Legacy `PlaybackSession.getFromOld`: the `playbackSessions` row of a session. */
function sessionRow(session: OpenPlaybackSession) {
  return {
    id: session.id,
    mediaItemId: session.episodeId || session.bookId,
    mediaItemType: session.episodeId ? 'podcastEpisode' : 'book',
    libraryId: session.libraryId,
    displayTitle: session.displayTitle,
    displayAuthor: session.displayAuthor,
    duration: session.duration,
    playMethod: session.playMethod,
    mediaPlayer: session.mediaPlayer,
    startTime: session.startTime,
    currentTime: session.currentTime,
    serverVersion: session.serverVersion || null,
    // Insert: a missing startedAt/updatedAt is now, as Sequelize's upsert fills them; `updateSessionRow` keeps the stored updatedAt.
    createdAt: session.startedAt ? new Date(session.startedAt) : new Date(),
    updatedAt: session.updatedAt ? new Date(session.updatedAt) : new Date(),
    userId: session.userId,
    deviceId: session.deviceInfo?.id || null,
    timeListening: session.timeListening,
    coverPath: session.coverPath,
    mediaMetadata: session.mediaMetadata,
    date: session.date,
    dayOfWeek: session.dayOfWeek,
    extraData: { libraryItemId: session.libraryItemId }
  }
}

/** Legacy `new PlaybackSession(sessionJson)` (`construct`): a session a client sent (local sync). */
function playbackSessionFromJSON(s: Record<string, any>): OpenPlaybackSession {
  const oldId = (id: string | null | undefined, ...prefixes: string[]) => (id && prefixes.some((p) => id.startsWith(p)) ? null : id)
  const session: OpenPlaybackSession = {
    id: s.id,
    userId: s.userId,
    libraryId: oldId(s.libraryId || null, 'lib_') as string | null,
    libraryItemId: oldId(s.libraryItemId, 'li_', 'local_') as string | null,
    bookId: s.bookId || null,
    episodeId: oldId(s.episodeId, 'ep_', 'local_') as string | null,
    mediaType: s.mediaType,
    mediaMetadata: s.mediaMetadata,
    chapters: s.chapters || [],
    displayTitle: s.displayTitle || '',
    displayAuthor: s.displayAuthor || '',
    coverPath: s.coverPath,
    duration: s.duration,
    playMethod: s.playMethod,
    mediaPlayer: s.mediaPlayer || null,
    deviceInfo: null,
    serverVersion: s.serverVersion,
    date: s.date,
    dayOfWeek: s.dayOfWeek,
    timeListening: s.timeListening || null,
    startTime: s.startTime || 0,
    currentTime: s.currentTime || 0,
    startedAt: s.startedAt,
    updatedAt: s.updatedAt || s.startedAt,
    lastSave: 0,
    audioTracks: [],
    stream: null,
    shareSessionId: null,
    mediaItemShareId: null,
    coverAspectRatio: null
  }
  // Local playback sessions dont set this date field so set using updatedAt
  if (!session.date && s.updatedAt) Object.assign(session, dateParts(new Date(s.updatedAt)))
  return session
}

/** One entry of `/session/local-all`'s `results` (legacy `syncLocalSession`'s return). */
export type LocalSyncResult = { id: unknown; success: boolean; progressSynced?: boolean; error?: string }

export interface PlaybackSessionDeps {
  db: Db
  ports: Plan3Ports
  libraryItems: LibraryItemService
}

/** Legacy `PlaybackSessionManager`: the open sessions in memory, their streams and their DB rows. */
export class PlaybackSessionService {
  sessions: OpenPlaybackSession[] = []
  /**
   * TODO in legacy: maps old `play_local_` ids to the uuid they were stored under. Remove after updated mobile versions.
   * Keyed `<userId>:<id>` (P2-R24): legacy's process-wide map let a second user's same id resolve to the first user's session.
   */
  private oldPlaybackSessionMap: Record<string, string> = {}

  constructor(private readonly deps: PlaybackSessionDeps) {}

  /** Legacy startup cleanup (`Database.cleanDatabase`, `Database.js:777-787`): sessions of 3 seconds or less are dropped. */
  async removeShortSessions(): Promise<void> {
    const removed = await this.deps.db.delete(playbackSessions).where(lte(playbackSessions.timeListening, 3)).returning({ id: playbackSessions.id })
    if (removed.length > 0) logger.warn(`Removed ${removed.length} sessions that were 3 seconds or less`)
  }

  getSession(sessionId: string): OpenPlaybackSession | undefined {
    return this.sessions.find((s) => s.id === sessionId)
  }

  getStream(sessionId: string): StreamHandle | null {
    return this.getSession(sessionId)?.stream || null
  }

  /** Legacy `getDeviceInfo(req, clientDeviceInfo)`; the route passes the request's IP and user agent as `client`. */
  getDeviceInfo(client: ClientInfo, deviceInfo: Record<string, unknown> | undefined, userId: string | null = null): Promise<DeviceInfoFields> {
    return getDeviceInfo(this.deps.db, client, deviceInfo, userId)
  }

  /** Legacy `startSessionRequest`: the new session's `toJSONForClient(libraryItem)`. */
  async startSessionRequest(user: AuthedUser, item: LibraryItemExpanded, episodeId: string | null, body: Record<string, unknown>, client: ClientInfo): Promise<unknown> {
    const deviceInfo = await this.getDeviceInfo(client, body?.deviceInfo as Record<string, unknown> | undefined, user.id)
    logger.debug(`[PlaybackSessionManager] startSessionRequest for device ${deviceDescription(deviceInfo)}`)
    const session = await this.startSession(user, deviceInfo, item, episodeId, body)
    return playbackSessionToJSONForClient(session, item)
  }

  /** Legacy `startSession`. */
  async startSession(user: AuthedUser, deviceInfo: DeviceInfoFields, item: LibraryItemExpanded, episodeId: string | null, options: Record<string, unknown>): Promise<OpenPlaybackSession> {
    // Read before the open-session filter: legacy has no await from the filter to the push on direct play, so two concurrent
    // starts on one device leave one open session (closing with no sync data never touches progress).
    const mediaItemId = episodeId || item.media.id
    const userProgress = await findMediaProgress(this.deps.db, user.id, mediaItemId)

    // Close any sessions already open for user and device
    const userSessions = this.sessions.filter((s) => s.userId === user.id && s.deviceInfo?.id === deviceInfo.id)
    for (const session of userSessions) {
      logger.info(`[PlaybackSessionManager] startSession: Closing open session "${session.displayTitle}" for user "${user.username}" (Device: ${deviceDescription(session.deviceInfo)})`)
      await this.closeSession(user, session, null)
    }

    const shouldDirectPlay = options.forceDirectPlay || (!options.forceTranscode && canDirectPlay(item, options.supportedMimeTypes, episodeId))
    const mediaPlayer = (options.mediaPlayer as string) || 'unknown'

    let userStartTime = 0
    if (userProgress) {
      if (userProgress.isFinished) {
        logger.info(`[PlaybackSessionManager] Starting session for user "${user.username}" and resetting progress for finished item "${item.media.title}"`)
        // Keep userStartTime as 0 so the client restarts the media
      } else {
        userStartTime = Number.parseFloat(String(userProgress.currentTime)) || 0
      }
    }

    const session = newPlaybackSession(item, user.id, mediaPlayer, deviceInfo, userStartTime, episodeId)

    if (shouldDirectPlay) {
      logger.debug(`[PlaybackSessionManager] "${user.username}" starting direct play session for item "${item.id}" with id ${session.id} (Device: ${deviceDescription(session.deviceInfo)})`)
      session.audioTracks = trackList(item, episodeId)
      session.playMethod = PlayMethod.DIRECTPLAY
    } else {
      logger.debug(`[PlaybackSessionManager] "${user.username}" starting stream session for item "${item.id}" (Device: ${deviceDescription(session.deviceInfo)})`)
      // Plan 3: the port generates the playlist, starts the transcode and clears `session.stream` when the stream closes.
      const stream = await this.deps.ports.transcode.openStream(session, userStartTime)
      session.audioTracks = [{ ...audioTrackFromStream(session.displayTitle, session.duration ?? 0, stream.clientPlaylistUri) }]
      session.stream = stream
      session.playMethod = PlayMethod.TRANSCODE
    }

    this.sessions.push(session)
    this.deps.ports.realtime.adminEmitter('user_stream_update', userToJSONForPublic(user, this.sessions))
    return session
  }

  /** Legacy `PlaybackSession.addListeningTime`. */
  private addListeningTime(session: OpenPlaybackSession, timeListened: unknown) {
    if (!timeListened || Number.isNaN(Number(timeListened))) return
    if (!session.date) Object.assign(session, dateParts()) // Set date info on first listening update
    session.timeListening = (session.timeListening as number) + Number.parseFloat(String(timeListened))
    session.updatedAt = Date.now()
  }

  /** Legacy `syncSession`: false when the item or its library is gone (the route answers 500). */
  async syncSession(user: AuthedUser, session: OpenPlaybackSession, syncData: Record<string, unknown>): Promise<boolean> {
    const item = await this.deps.libraryItems.getExpandedById(session.libraryItemId!)
    if (!item) {
      logger.error(`[PlaybackSessionManager] syncSession Library Item not found "${session.libraryItemId}"`)
      return false
    }
    const [library] = await this.deps.db.select().from(libraries).where(eq(libraries.id, item.libraryId!)).limit(1)
    if (!library) {
      logger.error(`[PlaybackSessionManager] syncSession Library not found "${item.libraryId}"`)
      return false
    }

    session.currentTime = syncData.currentTime as number
    this.addListeningTime(session, syncData.timeListened)
    logger.debug(`[PlaybackSessionManager] syncSession "${session.id}" (Device: ${deviceDescription(session.deviceInfo)}) | Total Time Listened: ${session.timeListening}`)

    const updateResponse = await createUpdateMediaProgress(this.deps.db, user, {
      libraryItemId: item.id,
      episodeId: session.episodeId,
      // The client's duration only when the session has none (upstream #5471).
      duration: session.duration || syncData.duration || 0,
      currentTime: syncData.currentTime,
      // Without a session duration it would be 0: left out, so it is computed from the client's duration.
      progress: session.duration ? sessionProgress(session) : undefined,
      markAsFinishedTimeRemaining: library.settings?.markAsFinishedTimeRemaining,
      markAsFinishedPercentComplete: library.settings?.markAsFinishedPercentComplete
    })
    if ('mediaProgress' in updateResponse) {
      this.deps.ports.realtime.clientEmitter(user.id, 'user_item_progress_updated', {
        id: updateResponse.mediaProgress.id,
        sessionId: session.id,
        deviceDescription: deviceDescription(session.deviceInfo),
        data: mediaProgressToOldJSON(updateResponse.mediaProgress)
      })
    }
    // Legacy does not await the save; awaited here so the response follows the write.
    await this.saveSession(session)
    return true
  }

  /** Legacy `closeSession`: sync (or save), tell admins and the owner, then drop it. */
  async closeSession(user: AuthedUser, session: OpenPlaybackSession, syncData: Record<string, unknown> | null = null): Promise<void> {
    if (syncData) await this.syncSession(user, session, syncData)
    else await this.saveSession(session)
    logger.debug(`[PlaybackSessionManager] closeSession "${session.id}"`)
    this.deps.ports.realtime.adminEmitter('user_stream_update', userToJSONForPublic(user, this.sessions))
    this.deps.ports.realtime.clientEmitter(session.userId!, 'user_session_closed', session.id)
    return this.removeSession(session.id)
  }

  /** Legacy `saveSession`: a session with no listening time is never saved; the first save inserts, later ones update. */
  async saveSession(session: OpenPlaybackSession): Promise<void> {
    if (!session.timeListening) return // Do not save a session with no listening time
    if (session.lastSave) return this.updateSessionRow(session)
    session.lastSave = Date.now()
    return this.createSessionRow(session)
  }

  /** Legacy `Database.createPlaybackSession` (`createFromOld`: an upsert, `silent`: the row's timestamps are the session's own). */
  private async createSessionRow(session: OpenPlaybackSession): Promise<void> {
    const row = sessionRow(session)
    await this.deps.db.insert(playbackSessions).values(row).onConflictDoUpdate({ target: playbackSessions.id, set: row })
  }

  /** Legacy `Database.updatePlaybackSession` (`updateFromOld`, `silent`). */
  private async updateSessionRow(session: OpenPlaybackSession): Promise<void> {
    // `silent` update: Sequelize drops undefined values and sets no timestamp, so a missing updatedAt keeps the stored one.
    const row = { ...sessionRow(session), updatedAt: session.updatedAt ? new Date(session.updatedAt) : undefined }
    await this.deps.db.update(playbackSessions).set(row).where(eq(playbackSessions.id, session.id))
  }

  /** Legacy `syncLocalSessionsRequest` after `getDeviceInfo`: each session in order, `{ results }`. */
  async syncLocalSessions(user: AuthedUser, sessions: Array<Record<string, unknown>>, deviceInfo: DeviceInfoFields): Promise<{ results: LocalSyncResult[] }> {
    const results: LocalSyncResult[] = []
    for (const sessionJson of sessions) {
      logger.info(`[PlaybackSessionManager] Syncing local session "${sessionJson.displayTitle}" (${sessionJson.id}) (updatedAt: ${sessionJson.updatedAt})`)
      results.push(await this.syncLocalSession(user, sessionJson, deviceInfo))
    }
    return { results }
  }

  /** Legacy `syncLocalSession`: store (or update) a session the client played offline, then sync the user's progress from it. */
  async syncLocalSession(user: AuthedUser, sessionJson: Record<string, unknown>, deviceInfo: DeviceInfoFields): Promise<LocalSyncResult> {
    // TODO: Combine libraryItem query with library query
    const libraryItem = await this.deps.libraryItems.getExpandedById(sessionJson.libraryItemId as string)
    const episode = sessionJson.episodeId && libraryItem && isPodcastMedia(libraryItem.media) ? libraryItem.media.podcastEpisodes.find((pe) => pe.id === sessionJson.episodeId) : null
    if (!libraryItem || (isPodcastMedia(libraryItem.media) && !episode)) {
      logger.error(`[PlaybackSessionManager] syncLocalSession: Media item not found for session "${sessionJson.displayTitle}" (${sessionJson.id})`)
      return { id: sessionJson.id, success: false, error: 'Media item not found' }
    }
    // P2-R24: legacy skips the access check the play routes make and stores the hidden item's title and metadata.
    if (!checkCanAccessLibraryItem(user, libraryItem)) {
      logger.error(`[PlaybackSessionManager] syncLocalSession: User "${user.username}" cannot access library item "${libraryItem.id}" for session "${sessionJson.displayTitle}" (${sessionJson.id})`)
      return { id: sessionJson.id, success: false, error: 'Media item not found' }
    }
    const [library] = await this.deps.db.select().from(libraries).where(eq(libraries.id, libraryItem.libraryId!)).limit(1)
    if (!library) {
      logger.error(`[PlaybackSessionManager] syncLocalSession: Library not found for session "${sessionJson.displayTitle}" (${sessionJson.id})`)
      return { id: sessionJson.id, success: false, error: 'Library not found' }
    }

    sessionJson.userId = user.id
    sessionJson.serverVersion = SERVER_VERSION

    // TODO: Temp update local playback session id to uuidv4 & library item/book/episode ids
    const clientSessionId = sessionJson.id
    // A non-string id throws here, as in legacy, where the unhandled rejection exits the process (P2-R26); here the error handler answers 500.
    if ((sessionJson.id as string | null | undefined)?.startsWith('play_local_')) {
      const key = `${user.id}:${sessionJson.id}`
      if (!this.oldPlaybackSessionMap[key]) {
        const newSessionId = crypto.randomUUID()
        this.oldPlaybackSessionMap[key] = newSessionId
        sessionJson.id = newSessionId
      } else {
        sessionJson.id = this.oldPlaybackSessionMap[key]
      }
    }
    if (sessionJson.libraryItemId !== libraryItem.id) {
      logger.info(`[PlaybackSessionManager] Mapped old libraryItemId "${sessionJson.libraryItemId}" to ${libraryItem.id}`)
      sessionJson.libraryItemId = libraryItem.id
      sessionJson.bookId = episode ? null : libraryItem.media.id
    }
    if (!sessionJson.bookId && !episode) sessionJson.bookId = libraryItem.media.id
    if (episode && sessionJson.episodeId !== episode.id) {
      logger.info(`[PlaybackSessionManager] Mapped old episodeId "${sessionJson.episodeId}" to ${episode.id}`)
      sessionJson.episodeId = episode.id
    }
    if (sessionJson.libraryId !== libraryItem.libraryId) sessionJson.libraryId = libraryItem.libraryId

    let session = await getStoredSession(this.deps.db, sessionJson.id as string)
    // P2-R24: legacy updates any user's stored session by id and reports its id and device back to the caller.
    if (session && session.userId !== user.id) {
      logger.error(`[PlaybackSessionManager] syncLocalSession: Session "${clientSessionId}" belongs to another user (requested by "${user.username}")`)
      return { id: clientSessionId, success: false, error: 'Media item not found' }
    }
    if (!session) {
      // New session from local
      session = playbackSessionFromJSON(sessionJson)
      session.deviceInfo = deviceInfoToJSON(deviceInfo)
      if (session.mediaMetadata == null) session.mediaMetadata = {}
      // Populate mediaMetadata with the current library items metadata for any keys not set by client
      const metadata = session.mediaMetadata as Record<string, unknown>
      const itemMetadata: Record<string, unknown> = isPodcastMedia(libraryItem.media) ? podcastOldMetadataToJSON(libraryItem.media) : bookOldMetadataToJSON(libraryItem.media)
      for (const key in itemMetadata) if (metadata[key] === undefined) metadata[key] = itemMetadata[key]
      if (session.displayTitle == null || session.displayTitle === '') session.displayTitle = libraryItem.title as string
      if (session.displayAuthor == null || session.displayAuthor === '') session.displayAuthor = libraryItem.authorNamesFirstLast as string
      session.duration = playbackDuration(libraryItem, (sessionJson.episodeId as string | null) ?? null)

      logger.debug(`[PlaybackSessionManager] Inserting new session for "${session.displayTitle}" (${session.id})`)
      await this.createSessionRow(session)
    } else {
      session.currentTime = sessionJson.currentTime as number
      session.timeListening = sessionJson.timeListening as number
      session.updatedAt = sessionJson.updatedAt as number

      let jsDate = new Date(sessionJson.updatedAt as number)
      if (Number.isNaN(jsDate.valueOf())) jsDate = new Date()
      Object.assign(session, dateParts(jsDate))

      logger.debug(`[PlaybackSessionManager] Updated session for "${session.displayTitle}" (${session.id})`)
      await this.updateSessionRow(session)
    }

    const result: LocalSyncResult = { id: session.id, success: true, progressSynced: false }

    const mediaItemId = session.episodeId || libraryItem.media.id
    let userProgressForItem = await findMediaProgress(this.deps.db, user.id, mediaItemId)
    // `PlaybackSession.mediaProgressObject`
    const progressPayload = {
      libraryItemId: libraryItem.id,
      episodeId: session.episodeId,
      duration: session.duration,
      currentTime: session.currentTime,
      progress: sessionProgress(session),
      lastUpdate: session.updatedAt,
      markAsFinishedPercentComplete: library.settings?.markAsFinishedPercentComplete,
      markAsFinishedTimeRemaining: library.settings?.markAsFinishedTimeRemaining
    }
    let updateResponse: Awaited<ReturnType<typeof createUpdateMediaProgress>> | null = null
    if (userProgressForItem) {
      if (userProgressForItem.updatedAt.valueOf() > session.updatedAt) {
        logger.info(`[PlaybackSessionManager] Not updating progress for "${session.displayTitle}" because it has been updated more recently (${userProgressForItem.updatedAt.valueOf()} > ${session.updatedAt}) (incoming currentTime: ${session.currentTime}) (current currentTime: ${userProgressForItem.currentTime})`)
      } else {
        logger.info(`[PlaybackSessionManager] Updating progress for "${session.displayTitle}" with current time ${session.currentTime} (previously ${userProgressForItem.currentTime})`)
        updateResponse = await createUpdateMediaProgress(this.deps.db, user, progressPayload)
      }
    } else {
      logger.info(`[PlaybackSessionManager] Creating new media progress for media item "${session.displayTitle}"`)
      updateResponse = await createUpdateMediaProgress(this.deps.db, user, progressPayload)
    }
    if (updateResponse) {
      result.progressSynced = 'mediaProgress' in updateResponse
      if ('mediaProgress' in updateResponse) userProgressForItem = updateResponse.mediaProgress
    }

    // Update user and emit socket event
    if (result.progressSynced) {
      this.deps.ports.realtime.clientEmitter(user.id, 'user_item_progress_updated', {
        id: userProgressForItem!.id,
        sessionId: session.id,
        deviceDescription: deviceDescription(session.deviceInfo),
        data: mediaProgressToOldJSON(userProgressForItem!)
      })
    }
    return result
  }

  /** Legacy `removeSession`: closes its stream, then forgets it. */
  async removeSession(sessionId: string): Promise<void> {
    const session = this.getSession(sessionId)
    if (!session) return
    if (session.stream) await this.deps.ports.transcode.closeStream(session.stream.id)
    this.sessions = this.sessions.filter((s) => s.id !== sessionId)
    logger.debug(`[PlaybackSessionManager] Removed session "${sessionId}"`)
  }

  /** Legacy `closeStaleOpenSessions` (Plan 3 cron): drops open sessions not updated in the last 36 hours, without saving. */
  async closeStaleOpenSessions(): Promise<void> {
    const updatedAtTimeCutoff = Date.now() - 1000 * 60 * 60 * 36
    const staleSessions = this.sessions.filter((session) => session.updatedAt < updatedAtTimeCutoff)
    for (const session of staleSessions) {
      logger.info(`[PlaybackSessionManager] Closing stale session "${session.displayTitle}" (${session.id}) last updated at ${new Date(session.updatedAt)}`)
      await this.removeSession(session.id)
    }
  }
}
