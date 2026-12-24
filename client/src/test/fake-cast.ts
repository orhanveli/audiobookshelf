import { vi } from 'vitest'
import type { CastLoadRequest, CastMediaInfo, CastQueueItem } from '@/lib/chromecast'

// A fake `chrome.cast` / `cast.framework` namespace for tests: constructors keep their arguments as fields, so a
// built request compares with `toEqual` against plain objects.

class Image {
  constructor(public url: string) {}
}
class MusicTrackMediaMetadata {}
class AudiobookChapterMediaMetadata {}
class MediaInfo {
  constructor(
    public contentId: string,
    public contentType: string
  ) {}
}
class QueueItem {
  constructor(public media: CastMediaInfo) {}
}
class QueueData {
  constructor(
    public id: string,
    public name: string | null,
    public description: string,
    public repeatMode: unknown,
    public items: CastQueueItem[],
    public startIndex: number,
    public startTime: number
  ) {}
}
class ContainerMetadata {
  declare title?: string | null
  constructor(public containerType: number) {}
}
class AudiobookContainerMetadata {}
class LoadRequest {}

export function installFakeCast() {
  const stateListeners: ((event: { sessionState: string }) => void)[] = []
  const controllerListeners = new Map<string, () => void>()
  const session = {
    sendMessage: vi.fn(),
    loadMedia: vi.fn((_request: CastLoadRequest) => Promise.resolve()),
    getMediaSession: vi.fn((): { media: { itemId?: number }; playerState: string } | null => null)
  }
  const context = {
    setOptions: vi.fn(),
    addEventListener: vi.fn((_type: string, listener: (event: { sessionState: string }) => void) => void stateListeners.push(listener)),
    getCurrentSession: vi.fn(() => session)
  }
  const player = { currentTime: 0, volumeLevel: 1 }
  const controller = {
    addEventListener: vi.fn((type: string, listener: () => void) => void controllerListeners.set(type, listener)),
    removeEventListener: vi.fn(),
    stop: vi.fn(),
    playOrPause: vi.fn(),
    seek: vi.fn(),
    setVolumeLevel: vi.fn()
  }
  window.chrome = {
    cast: {
      Image,
      AutoJoinPolicy: { ORIGIN_SCOPED: 'origin_scoped' },
      media: {
        MusicTrackMediaMetadata,
        AudiobookChapterMediaMetadata,
        MediaInfo,
        QueueItem,
        QueueData,
        ContainerMetadata,
        AudiobookContainerMetadata,
        LoadRequest,
        QueueType: { AUDIOBOOK: 'AUDIOBOOK', PODCAST_SERIES: 'PODCAST_SERIES' },
        ContainerType: { GENERIC_CONTAINER: 0 }
      }
    }
  }
  window.cast = {
    CastContext: { getInstance: () => context },
    CastContextEventType: { SESSION_STATE_CHANGED: 'sessionstatechanged' },
    SessionState: { SESSION_STARTED: 'SESSION_STARTED', SESSION_RESUMED: 'SESSION_RESUMED', SESSION_ENDED: 'SESSION_ENDED' },
    RemotePlayer: class {
      constructor() {
        return player
      }
    } as unknown as new () => typeof player,
    RemotePlayerController: class {
      constructor() {
        return controller
      }
    } as unknown as new () => typeof controller,
    RemotePlayerEventType: { MEDIA_INFO_CHANGED: 'mediaInfoChanged' }
  }
  return {
    session,
    context,
    player,
    controller,
    fireSessionState: (sessionState: string) => stateListeners.forEach((l) => l({ sessionState })),
    fireMediaInfoChanged: () => controllerListeners.get('mediaInfoChanged')?.(),
    uninstall: () => {
      delete window.chrome
      delete window.cast
    }
  }
}
