import { api } from '@/lib/http'
import { CHROMECAST_RECEIVER_ID } from '@/config'
import type { LibraryItem } from '@/api/types/library-item'
import { getLibraryItemCoverSrc } from '@/lib/covers'
import { useLibraryStore } from '@/stores/library'
import { usePlayerStore } from '@/stores/player'

// Port of legacy `plugins/chromecast.js`, plus the subset of the Cast sender SDK types the player uses
// (the SDK has no typings in the pinned dependencies).

export const CAST_SDK_URL = 'https://www.gstatic.com/cv/js/sender/v1/cast_sender.js?loadCastFramework=1'
export const CAST_NAMESPACE = 'urn:x-cast:com.audiobookshelf.cast'

export interface CastImage {
  url: string
}
export interface MusicTrackMediaMetadata {
  albumArtist?: string | null
  artist?: string | null
  title?: string
  albumName?: string | null
  images?: CastImage[]
}
export interface AudiobookChapterMediaMetadata {
  bookTitle?: string | null
  chapterNumber?: number
  chapterTitle?: string
  images?: CastImage[]
  title?: string
  subtitle?: string | null
}
export interface CastMediaInfo {
  contentId: string
  contentType: string
  metadata?: MusicTrackMediaMetadata | AudiobookChapterMediaMetadata
  itemId?: number
  duration?: number
}
export interface CastQueueItem {
  media: CastMediaInfo
}
export interface CastContainerMetadata {
  title?: string | null
  authors?: string[]
  narrators?: string[]
  publisher?: string
}
export interface CastQueueData {
  items: CastQueueItem[]
  startTime: number
  containerMetadata?: CastContainerMetadata
  queueType?: string
}
export interface CastLoadRequest {
  queueData?: CastQueueData
  currentTime?: number
  autoplay?: boolean
  playbackRate?: number
}

export interface ChromeCastNamespace {
  Image: new (url: string) => CastImage
  AutoJoinPolicy: { ORIGIN_SCOPED: string }
  media: {
    MusicTrackMediaMetadata: new () => MusicTrackMediaMetadata
    AudiobookChapterMediaMetadata: new () => AudiobookChapterMediaMetadata
    MediaInfo: new (contentId: string, contentType: string) => CastMediaInfo
    QueueItem: new (media: CastMediaInfo) => CastQueueItem
    /** Legacy passes `false` as the repeat mode. */
    QueueData: new (id: string, name: string | null, description: string, repeatMode: unknown, items: CastQueueItem[], startIndex: number, startTime: number) => CastQueueData
    ContainerMetadata: new (type: number) => CastContainerMetadata
    AudiobookContainerMetadata: new () => CastContainerMetadata
    LoadRequest: new () => CastLoadRequest
    QueueType: { AUDIOBOOK: string; PODCAST_SERIES: string }
    ContainerType: { GENERIC_CONTAINER: number }
  }
}

export interface CastMediaSession {
  media: { itemId?: number }
  playerState: string
}
export interface CastSession {
  sendMessage(namespace: string, message: unknown): unknown
  loadMedia(request: CastLoadRequest): Promise<unknown>
  getMediaSession(): CastMediaSession | null
}
export interface CastContext {
  setOptions(options: { receiverApplicationId: string; autoJoinPolicy: string | null }): void
  addEventListener(type: string, listener: (event: { sessionState: string }) => void): void
  getCurrentSession(): CastSession | null
}
export interface RemotePlayer {
  currentTime: number
  volumeLevel: number
}
export interface RemotePlayerController {
  addEventListener(type: string, listener: () => void): void
  removeEventListener(type: string, listener: () => void): void
  stop(): void
  playOrPause(): void
  seek(): void
  setVolumeLevel(): void
}
export interface CastFramework {
  CastContext: { getInstance(): CastContext }
  CastContextEventType: { SESSION_STATE_CHANGED: string }
  SessionState: { SESSION_STARTED: string; SESSION_RESUMED: string; SESSION_ENDED: string }
  RemotePlayer: new () => RemotePlayer
  RemotePlayerController: new (player: RemotePlayer) => RemotePlayerController
  RemotePlayerEventType: { MEDIA_INFO_CHANGED: string }
}

declare global {
  interface Window {
    chrome?: { cast?: ChromeCastNamespace }
    cast?: CastFramework
    __onGCastApiAvailable?: (isAvailable: boolean) => void
  }
}

/** The SDK namespaces; only called once the SDK reported itself available. */
export function chromeCast(): ChromeCastNamespace {
  return window.chrome!.cast!
}
export function castFramework(): CastFramework {
  return window.cast!
}

/** Legacy `$root.castPlayer` / `$root.castPlayerController`. */
let remote: { player: RemotePlayer; controller: RemotePlayerController } | null = null
export function getRemotePlayer(): { player: RemotePlayer; controller: RemotePlayerController } | null {
  return remote
}

/** Legacy `$eventBus` `cast-session-active` (only the player listens). */
const activeListeners = new Set<(isActive: boolean) => void>()
export function onCastSessionActive(listener: (isActive: boolean) => void): () => void {
  activeListeners.add(listener)
  return () => activeListeners.delete(listener)
}
const emitActive = (isActive: boolean) => activeListeners.forEach((l) => l(isActive))

/** Absolute cover URL for the receiver (legacy prefixed `window.location.origin`). */
export function castCoverUrl(item: Pick<LibraryItem, 'id' | 'updatedAt' | 'media'>): string {
  return `${window.location.origin}${getLibraryItemCoverSrc(item)}`
}

/** Legacy `sendInit`: background covers for the receiver, the first 40 items of the current library that have one. */
async function sendInit(castContext: CastContext): Promise<void> {
  const libraryId = useLibraryStore.getState().currentLibraryId
  const covers = await api
    .get<{ results: LibraryItem[] }>(`/api/libraries/${libraryId}/items?limit=40&minified=1`)
    .then((data) => data.results.filter((b) => b.media.coverPath).map(castCoverUrl))
    .catch((error) => {
      console.error('failed to fetch books', error)
      return null
    })
  castContext.getCurrentSession()?.sendMessage(CAST_NAMESPACE, { covers })
}

function initializeCastApi(): void {
  const cast = castFramework()
  const castContext = cast.CastContext.getInstance()
  castContext.setOptions({
    receiverApplicationId: CHROMECAST_RECEIVER_ID,
    autoJoinPolicy: window.chrome?.cast ? window.chrome.cast.AutoJoinPolicy.ORIGIN_SCOPED : null
  })

  castContext.addEventListener(cast.CastContextEventType.SESSION_STATE_CHANGED, (event) => {
    switch (event.sessionState) {
      case cast.SessionState.SESSION_STARTED:
        usePlayerStore.getState().setCasting(true)
        void sendInit(castContext)
        setTimeout(() => emitActive(true), 500)
        break
      case cast.SessionState.SESSION_RESUMED:
        // Legacy does not set isCasting on resume.
        setTimeout(() => emitActive(true), 500)
        break
      case cast.SessionState.SESSION_ENDED:
        usePlayerStore.getState().setCasting(false)
        emitActive(false)
        break
    }
  })

  usePlayerStore.getState().setChromecastInitialized(true)

  const player = new cast.RemotePlayer()
  remote = { player, controller: new cast.RemotePlayerController(player) }
}

let scriptAdded = false

/** Legacy `login.vue` `setUser` → `plugins/chromecast.js`: loads the Cast sender SDK once (after login, when `chromecastEnabled`). */
export function loadChromecast(): void {
  if (scriptAdded) return
  scriptAdded = true
  window.__onGCastApiAvailable = (isAvailable) => {
    if (isAvailable) initializeCastApi()
  }
  const script = document.createElement('script')
  script.type = 'text/javascript'
  script.src = CAST_SDK_URL
  document.head.appendChild(script)
}
