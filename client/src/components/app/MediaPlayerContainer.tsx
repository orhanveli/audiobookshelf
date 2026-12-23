import { Link } from '@tanstack/react-router'
import { Fragment, useEffect, useRef, useState } from 'react'
import { useBookCoverAspectRatio } from '@/api/libraries'
import type { Chapter, LibraryItem } from '@/api/types/library-item'
import type { AudioBookmark } from '@/api/types/user'
import { bus, type PlayItemRequest } from '@/lib/bus'
import { loadChromecast, onCastSessionActive } from '@/lib/chromecast'
import { Constants } from '@/lib/constants'
import { getLibraryItemCoverSrc } from '@/lib/covers'
import { secondsToTimestamp } from '@/lib/format'
import { api, apiUrl } from '@/lib/http'
import { useStrings } from '@/lib/i18n'
import { getBookmarksForItem } from '@/lib/permissions'
import { useSocketEvent } from '@/lib/socket'
import { toast } from '@/lib/toast'
import { useWindowSize } from '@/lib/use-window-size'
import PlayerHandler, { type PlayerHandlerHost } from '@/players/PlayerHandler'
import { usePlayerStore } from '@/stores/player'
import { useSession } from '@/stores/session'
import { BookCover } from '../covers/BookCover'
import { BookmarksModal } from '../modals/BookmarksModal'
import { QueueItemsModal } from '../modals/player/QueueItemsModal'
import { SleepTimerModal, type SleepTime, type SleepTimerType } from '../modals/SleepTimerModal'
import { PlayerUi, type PlayerUiHandle } from '../player/PlayerUi'
import { Tooltip } from '../ui/Tooltip'
import { ExplicitIndicator } from '../widgets/ExplicitIndicator'
import './MediaPlayerContainer.css'

const noChapters: Chapter[] = []

function chaptersOf(item: LibraryItem | null, episodeId: string | null): Chapter[] {
  if (!item) return noChapters
  if (item.mediaType === 'podcast') {
    const episode = episodeId ? item.media.episodes?.find((ep) => ep.id === episodeId) : null
    return episode?.chapters || noChapters
  }
  return item.media.chapters || noChapters
}

const findChapter = (chapters: Chapter[], time: number) => chapters.find((chapter) => chapter.start <= time && time < chapter.end)

/** Legacy `app/MediaPlayerContainer.vue`: the bottom player bar. Mounted once by DefaultLayout; owns the `PlayerHandler`. */
export function MediaPlayerContainer() {
  const strings = useStrings()
  const { isMobile } = useWindowSize()
  const streamLibraryItem = usePlayerStore((s) => s.streamLibraryItem)
  const streamEpisodeId = usePlayerStore((s) => s.streamEpisodeId)
  const playerQueueItems = usePlayerStore((s) => s.queueItems)
  const user = useSession((s) => s.user)
  const userId = user?.id
  const libraryCoverAspectRatio = useBookCoverAspectRatio()

  const playerUiRef = useRef<PlayerUiHandle>(null)
  const [totalDuration, setTotalDuration] = useState(0)
  const [showBookmarksModal, setShowBookmarksModal] = useState(false)
  const [bookmarkCurrentTime, setBookmarkCurrentTime] = useState(0)
  const [playerLoading, setPlayerLoading] = useState(false)
  const [isPlaying, setIsPlayingState] = useState(false)
  const [currentTime, setCurrentTimeState] = useState(0)
  const [showSleepTimerModal, setShowSleepTimerModal] = useState(false)
  const [showPlayerQueueItemsModal, setShowPlayerQueueItemsModal] = useState(false)
  const [sleepTimerSet, setSleepTimerSet] = useState(false)
  const [sleepTimerRemaining, setSleepTimerRemainingState] = useState(0)
  const [sleepTimerType, setSleepTimerType] = useState<SleepTimerType | null>(null)
  const [displayTitle, setDisplayTitle] = useState<string | null>(null)
  const [currentPlaybackRate, setCurrentPlaybackRate] = useState(1)
  const [coverAspectRatio, setCoverAspectRatio] = useState(1)

  const media = streamLibraryItem?.media
  const mediaMetadata = media?.metadata
  const isPodcast = streamLibraryItem?.mediaType === 'podcast'
  const chapters = chaptersOf(streamLibraryItem, streamEpisodeId)
  const currentChapter = findChapter(chapters, currentTime)
  const libraryItemId = streamLibraryItem?.id ?? null
  const bookmarks: AudioBookmark[] = libraryItemId ? getBookmarksForItem(user, libraryItemId) : []
  const title = displayTitle || mediaMetadata?.title || 'No Title'
  const authors = mediaMetadata && 'authors' in mediaMetadata ? mediaMetadata.authors || [] : []
  const podcastAuthor = mediaMetadata && 'author' in mediaMetadata ? mediaMetadata.author || strings.LabelUnknown : null
  const currentPlayerQueueIndex = !libraryItemId ? -1 : playerQueueItems.findIndex((i) => (streamEpisodeId ? i.episodeId === streamEpisodeId : i.libraryItemId === libraryItemId))
  const hasNextItemInQueue = currentPlayerQueueIndex < playerQueueItems.length - 1

  // Mutable state the handler's callbacks and timers read (legacy read `this.*` at call time).
  const live = useRef({ sleepTimer: undefined as ReturnType<typeof setInterval> | undefined, sleepTimerRemaining: 0, sleepTimerSet: false, sleepTimerType: null as SleepTimerType | null, lastChapterId: null as number | null, currentPlaybackRate: 1, syncFailedToast: null as string | null, isPlaying: false })

  const setSleepTimerRemaining = (v: number) => {
    live.current.sleepTimerRemaining = v
    setSleepTimerRemainingState(v)
  }

  const clearSleepTimer = () => {
    clearInterval(live.current.sleepTimer)
    live.current.sleepTimer = undefined
    setSleepTimerRemaining(0)
    live.current.sleepTimerSet = false
    setSleepTimerSet(false)
    live.current.sleepTimerType = null
    setSleepTimerType(null)
  }

  const sleepTimerEnd = () => {
    clearSleepTimer()
    handler.pause()
    toast.info(strings.ToastSleepTimerDone)
  }

  const runSleepTimer = (time: SleepTime) => {
    setSleepTimerRemaining(time.seconds)
    let lastTick = Date.now()
    clearInterval(live.current.sleepTimer)
    live.current.sleepTimer = setInterval(() => {
      const elapsed = Date.now() - lastTick
      lastTick = Date.now()
      setSleepTimerRemaining(live.current.sleepTimerRemaining - elapsed / 1000)
      if (live.current.sleepTimerRemaining <= 0) latest.current.sleepTimerEnd()
    }, 1000)
  }

  const setSleepTimer = (time: SleepTime) => {
    live.current.sleepTimerSet = true
    setSleepTimerSet(true)
    setShowSleepTimerModal(false)
    live.current.sleepTimerType = time.timerType
    setSleepTimerType(time.timerType)
    if (time.timerType === Constants.SleepTimerTypes.COUNTDOWN) runSleepTimer(time)
  }

  // Legacy compared with `lastChapterId` from the last end-of-chapter check; it is never reset (ported as is).
  const checkChapterEnd = (time: number) => {
    const chapter = findChapter(latest.current.chapters, time)
    if (!chapter) return
    if (live.current.lastChapterId !== chapter.id) {
      // Chapter changed - if we had a previous chapter, this means we crossed a boundary
      // Fixed (P4-R14): legacy tested `if (this.lastChapterId)`, so a timer set in chapter id 0 skipped its end.
      if (live.current.lastChapterId !== null) latest.current.sleepTimerEnd()
      live.current.lastChapterId = chapter.id
    }
  }

  const updateMediaSessionPlaybackState = () => {
    if ('mediaSession' in navigator) navigator.mediaSession.playbackState = live.current.isPlaying ? 'playing' : 'paused'
  }

  const host: PlayerHandlerHost = {
    setCurrentTime(time) {
      setCurrentTimeState(time)
      playerUiRef.current?.setCurrentTime(time)
      if (live.current.sleepTimerType === Constants.SleepTimerTypes.CHAPTER && live.current.sleepTimerSet) checkChapterEnd(time)
    },
    setDuration(duration) {
      setTotalDuration(duration)
      playerUiRef.current?.setDuration(duration)
    },
    setBufferTime: (time) => playerUiRef.current?.setBufferTime(time),
    setPlaying(playing) {
      live.current.isPlaying = playing
      setIsPlayingState(playing)
      usePlayerStore.getState().setIsPlaying(playing)
      updateMediaSessionPlaybackState()
    },
    setLoading: setPlayerLoading,
    setMediaSession: () => latest.current.setMediaSession(),
    mediaFinished: (id, episodeId) => latest.current.mediaFinished(id, episodeId),
    showFailedProgressSyncs() {
      if (live.current.syncFailedToast) toast.dismiss(live.current.syncFailedToast)
      live.current.syncFailedToast = toast.error(strings.ToastProgressIsNotBeingSynced, { timeout: false })
    }
  }
  // The handler outlives renders; it calls the latest closures through this ref.
  const hostRef = useRef(host)
  hostRef.current = host
  const [handler] = useState(
    () =>
      new PlayerHandler({
        setCurrentTime: (t) => hostRef.current.setCurrentTime(t),
        setDuration: (d) => hostRef.current.setDuration(d),
        setBufferTime: (t) => hostRef.current.setBufferTime(t),
        setPlaying: (p) => hostRef.current.setPlaying(p),
        setLoading: (l) => hostRef.current.setLoading(l),
        setMediaSession: () => hostRef.current.setMediaSession(),
        mediaFinished: (id, ep) => hostRef.current.mediaFinished(id, ep),
        showFailedProgressSyncs: () => hostRef.current.showFailedProgressSyncs()
      })
  )

  const mounted = useRef(false)

  const seek = (time: number) => handler.seek(time)
  const setPlaybackRate = (rate: number) => {
    live.current.currentPlaybackRate = rate
    setCurrentPlaybackRate(rate)
    handler.setPlaybackRate(rate)
  }

  const closePlayer = () => {
    handler.closePlayer()
    usePlayerStore.getState().setMediaPlaying(null)
  }

  const playLibraryItem = async (payload: PlayItemRequest) => {
    const id = payload.libraryItemId
    const episodeId = payload.episodeId || null

    if (handler.libraryItemId == id && handler.episodeId == episodeId) {
      if (payload.startTime != null && !isNaN(payload.startTime)) seek(payload.startTime)
      else handler.play()
      return
    }

    const libraryItem = await api.get<LibraryItem>(`/api/items/${id}?expanded=1`).catch((error: unknown) => {
      console.error('Failed to fetch full item', error)
      return null
    })
    if (!libraryItem || !mounted.current) return

    usePlayerStore.getState().setMediaPlaying({ libraryItem, episodeId, queueItems: payload.queueItems || [] })
    // Set cover aspect ratio for this item's library since the library may change
    setCoverAspectRatio(latest.current.libraryCoverAspectRatio)
    // Legacy `checkUpdateChapterTrack` on the next tick: the chapter track is derived from the chapters here.
    playerUiRef.current?.checkUpdateChapterTrack()

    handler.load(libraryItem, episodeId, true, live.current.currentPlaybackRate, payload.startTime)
  }

  const playQueueItem = (payload: { index: number }) => {
    const queueItems = usePlayerStore.getState().queueItems
    if (payload?.index === undefined) return console.error('playQueueItem: No index provided')
    const item = queueItems[payload.index]
    if (!item) return console.error('playQueueItem: No item found at index', payload.index)
    void playLibraryItem({ libraryItemId: item.libraryItemId, episodeId: item.episodeId || null, queueItems })
  }

  const mediaFinished = (finishedId: string | null, episodeId: string | null) => {
    const { queueItems, queueAutoPlay } = usePlayerStore.getState()
    // Play next item in queue
    if (!queueItems.length || !queueAutoPlay) return
    let currentQueueIndex = queueItems.findIndex((i) => (episodeId ? i.libraryItemId === finishedId && i.episodeId === episodeId : i.libraryItemId === finishedId))
    if (currentQueueIndex < 0) {
      console.error('Media finished not found in queue - using first in queue', queueItems)
      currentQueueIndex = -1
    }
    if (currentQueueIndex === queueItems.length - 1) return
    const next = queueItems[currentQueueIndex + 1]
    if (next) void playLibraryItem({ libraryItemId: next.libraryItemId, episodeId: next.episodeId || null, queueItems })
  }

  const setMediaSession = () => {
    const item = usePlayerStore.getState().streamLibraryItem
    setDisplayTitle(handler.displayTitle)
    if (!item) {
      console.error('setMediaSession: No library item set')
      return
    }
    // https://developer.mozilla.org/en-US/docs/Web/API/Media_Session_API
    if (!('mediaSession' in navigator)) {
      console.warn('Media session not available')
      return
    }
    const metadata = item.media.metadata
    const itemChapters = chaptersOf(item, usePlayerStore.getState().streamEpisodeId)
    const init: MediaMetadataInit & { chapterInfo: { title: string; startTime: number }[] } = {
      title: handler.displayTitle || metadata.title || 'No Title',
      artist: handler.displayAuthor || ('authorName' in metadata ? metadata.authorName : undefined) || 'Unknown',
      album: ('seriesName' in metadata ? metadata.seriesName : undefined) || '',
      artwork: [{ src: getLibraryItemCoverSrc(item, apiUrl('/Logo.png'), true) }],
      chapterInfo: itemChapters.map((chapter) => ({ title: chapter.title, startTime: chapter.start }))
    }
    navigator.mediaSession.metadata = new MediaMetadata(init)

    navigator.mediaSession.setActionHandler('play', () => handler.play())
    navigator.mediaSession.setActionHandler('pause', () => handler.pause())
    navigator.mediaSession.setActionHandler('stop', () => handler.pause())
    navigator.mediaSession.setActionHandler('seekbackward', () => handler.jumpBackward())
    navigator.mediaSession.setActionHandler('seekforward', () => handler.jumpForward())
    navigator.mediaSession.setActionHandler('seekto', (e) => {
      if (e.seekTime != null && !isNaN(e.seekTime)) handler.seek(e.seekTime)
    })
    // Legacy maps previous / next track to the jumps.
    navigator.mediaSession.setActionHandler('previoustrack', () => handler.jumpBackward())
    navigator.mediaSession.setActionHandler('nexttrack', () => handler.jumpForward())
  }

  const latest = useRef({ sleepTimerEnd, setMediaSession, mediaFinished, playLibraryItem, playQueueItem, chapters, libraryCoverAspectRatio })
  latest.current = { sleepTimerEnd, setMediaSession, mediaFinished, playLibraryItem, playQueueItem, chapters, libraryCoverAspectRatio }

  useEffect(() => {
    const offs = [
      bus.on('playback-seek', (t) => handler.seek(t)),
      // When updating progress from another session
      bus.on('playback-time-update', (t) => handler.seek(t, false)),
      bus.on('play-queue-item', (p) => latest.current.playQueueItem(p)),
      bus.on('play-item', (p) => void latest.current.playLibraryItem(p)),
      bus.on('pause-item', () => handler.pause()),
      bus.on('user-session-closed', (sessionId) => {
        if (handler.currentSessionId !== sessionId) return
        handler.resetPlayer() // Closes player without reporting to server
        usePlayerStore.getState().setMediaPlaying(null)
      }),
      onCastSessionActive((isActive) => {
        // Cast session started switch to cast player / ended switch to local player
        if ((isActive && handler.isPlayingLocalItem) || (!isActive && handler.isPlayingCastedItem)) handler.switchPlayer()
      })
    ]
    return () => offs.forEach((off) => off())
  }, [handler])

  // Logout, an expired login and the error screen take the layout away: the player stops with it (legacy's played on). StrictMode runs
  // this cleanup right after the first mount, when nothing plays; the handler stays usable.
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      clearInterval(live.current.sleepTimer)
      if (!handler.player) return
      // Logout and an expired login remove the token: no request then.
      if (localStorage.getItem('token') && handler.currentSessionId) handler.closePlayer()
      else handler.resetPlayer()
      usePlayerStore.getState().setMediaPlaying(null)
    }
  }, [handler])

  // Legacy `login.vue` `setUser` loaded the Cast SDK when the server enables it; here once per signed-in user.
  useEffect(() => {
    if (userId && useSession.getState().serverSettings?.chromecastEnabled) loadChromecast()
  }, [userId])

  useSocketEvent('stream_open', (stream) => console.log(`[MediaPlayerContainer] Stream session open`, stream))
  useSocketEvent('stream_ready', () => playerUiRef.current?.setStreamReady())
  useSocketEvent('stream_reset', ({ startTime, streamId }) => handler.resetStream(startTime, streamId))

  if (!streamLibraryItem) return null

  const bookCoverWidth = (isMobile ? 64 : 77) / coverAspectRatio

  return (
    <div id="mediaPlayerContainer" className="w-full fixed bottom-0 left-0 right-0 h-48 lg:h-40 z-50 bg-primary px-2 lg:px-4 pb-1 lg:pb-4 pt-2">
      <div className="absolute left-2 top-2 lg:left-4 cursor-pointer">
        <BookCover expandOnClick libraryItem={streamLibraryItem} width={bookCoverWidth} bookCoverAspectRatio={coverAspectRatio} />
      </div>
      <div className={`flex items-start mb-6 lg:mb-0 ${coverAspectRatio === 1 ? 'pl-18 sm:pl-24' : 'pl-12 sm:pl-16'}`}>
        <div className="min-w-0 w-full">
          <div className="flex items-center">
            <Link to="/item/$id" params={{ id: streamLibraryItem.id }} className="hover:underline cursor-pointer text-sm sm:text-lg block truncate">
              {title}
            </Link>
            {!!mediaMetadata?.explicit && <ExplicitIndicator />}
          </div>
          <div className="text-gray-400 flex items-center w-1/2 sm:w-4/5 lg:w-2/5">
            <span className="material-symbols text-sm">person</span>
            {isPodcast && podcastAuthor ? (
              <div className="pl-1 sm:pl-1.5 text-xs sm:text-base truncate">{podcastAuthor}</div>
            ) : authors.length ? (
              <div className="pl-1 sm:pl-1.5 text-xs sm:text-base truncate">
                {authors.map((author, index) => (
                  <Fragment key={index}>
                    <Link to="/author/$id" params={{ id: author.id }} className="hover:underline">
                      {author.name}
                      {index < authors.length - 1 && <span>,&nbsp;</span>}
                    </Link>
                  </Fragment>
                ))}
              </div>
            ) : (
              <div className="text-xs sm:text-base cursor-pointer pl-1 sm:pl-1.5">{strings.LabelUnknown}</div>
            )}
          </div>

          <div className="text-gray-400 flex items-center">
            <span className="material-symbols text-xs">schedule</span>
            <p className="font-mono text-xs sm:text-sm pl-1 sm:pl-1.5 pb-px">{secondsToTimestamp(totalDuration / currentPlaybackRate)}</p>
          </div>
        </div>
        <div className="grow" />
        <Tooltip html direction="top" text={strings.LabelClosePlayer}>
          <button aria-label={strings.LabelClosePlayer} className="material-symbols sm:px-2 py-1 lg:p-4 cursor-pointer text-xl sm:text-2xl" onClick={closePlayer}>
            close
          </button>
        </Tooltip>
      </div>
      <PlayerUi
        ref={playerUiRef}
        chapters={chapters}
        currentChapter={currentChapter}
        paused={!isPlaying}
        loading={playerLoading}
        bookmarks={bookmarks}
        sleepTimerSet={sleepTimerSet}
        sleepTimerRemaining={sleepTimerRemaining}
        sleepTimerType={sleepTimerType}
        isPodcast={isPodcast}
        hasNextItemInQueue={hasNextItemInQueue}
        onPlayPause={() => handler.playPause()}
        onJumpForward={() => handler.jumpForward()}
        onJumpBackward={() => handler.jumpBackward()}
        onSetVolume={(v) => handler.setVolume(v)}
        onSetPlaybackRate={setPlaybackRate}
        onSeek={seek}
        onNextItemInQueue={() => {
          if (hasNextItemInQueue) playQueueItem({ index: currentPlayerQueueIndex + 1 })
        }}
        onClose={closePlayer}
        onShowBookmarks={() => {
          setBookmarkCurrentTime(currentTime)
          setShowBookmarksModal(true)
        }}
        onShowSleepTimer={() => setShowSleepTimerModal(true)}
        onShowPlayerQueueItems={() => setShowPlayerQueueItemsModal(true)}
      />

      <BookmarksModal
        open={showBookmarksModal}
        onOpenChange={setShowBookmarksModal}
        bookmarks={bookmarks}
        currentTime={bookmarkCurrentTime}
        playbackRate={currentPlaybackRate}
        libraryItemId={streamLibraryItem.id}
        onSelect={(bookmark) => {
          seek(bookmark.time)
          setShowBookmarksModal(false)
        }}
      />

      <SleepTimerModal
        open={showSleepTimerModal}
        onOpenChange={setShowSleepTimerModal}
        timerSet={sleepTimerSet}
        timerType={sleepTimerType}
        remaining={sleepTimerRemaining}
        hasChapters={!!chapters.length}
        onSet={setSleepTimer}
        onCancel={() => {
          setShowSleepTimerModal(false)
          clearSleepTimer()
        }}
        onIncrement={(amount) => {
          if (!live.current.sleepTimerSet) return
          setSleepTimerRemaining(live.current.sleepTimerRemaining + amount)
        }}
        onDecrement={(amount) => {
          if (live.current.sleepTimerRemaining < amount) return setSleepTimerRemaining(3)
          setSleepTimerRemaining(Math.max(0, live.current.sleepTimerRemaining - amount))
        }}
      />

      <QueueItemsModal open={showPlayerQueueItemsModal} onOpenChange={setShowPlayerQueueItemsModal} />
    </div>
  )
}
