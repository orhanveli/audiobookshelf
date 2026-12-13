import { useLoaderData } from '@tanstack/react-router'
import { FastAverageColor } from 'fast-average-color'
import { useEffect, useRef, useState, type SyntheticEvent } from 'react'
import { sendShareProgress } from '@/api/share'
import type { PublicMediaItemShare } from '@/api/types/share'
import { BlankLayout } from '@/components/app/BlankLayout'
import { ErrorScreen } from '@/components/app/ErrorScreen'
import { PlayerUi, type PlayerUiHandle } from '@/components/player/PlayerUi'
import { Tooltip } from '@/components/ui/Tooltip'
import { bus } from '@/lib/bus'
import { Constants, Hotkeys, KeyNames, type HotkeyName } from '@/lib/constants'
import { placeholderCoverSrc } from '@/lib/covers'
import { downloadFile } from '@/lib/download'
import { apiUrl } from '@/lib/http'
import { useStrings } from '@/lib/i18n'
import { toast } from '@/lib/toast'
import { useWindowSize } from '@/lib/use-window-size'
import { loadUserSettings, useUserSettings } from '@/stores/user-settings'
import type AudioTrack from '@/players/AudioTrack'
import LocalAudioPlayer from '@/players/LocalAudioPlayer'

/** Legacy `pages/share/_slug.vue` (blank layout, no session): the 404 screen when the share did not load. */
export function Page() {
  const { mediaItemShare } = useLoaderData({ from: '/share/$slug' })
  if (!mediaItemShare) return <ErrorScreen statusCode={404} message="Media item not found or expired" />
  return <SharePlayer mediaItemShare={mediaItemShare} />
}

// Legacy `getHotkeyName`.
function hotkeyName(e: KeyboardEvent): string | null {
  const keyName = KeyNames[e.keyCode || e.which]
  if (!keyName) return null
  return e.shiftKey ? 'Shift-' + keyName : keyName
}
const audioPlayerHotkeys: string[] = Object.values(Hotkeys.AudioPlayer)

function SharePlayer({ mediaItemShare }: { mediaItemShare: PublicMediaItemShare }) {
  const strings = useStrings()
  const playbackSession = mediaItemShare.playbackSession
  const { width: windowWidth, height: windowHeight } = useWindowSize()
  const jumpForwardAmount = useUserSettings((s) => s.settings.jumpForwardAmount)
  const jumpBackwardAmount = useUserSettings((s) => s.settings.jumpBackwardAmount)
  const [playerState, setPlayerState] = useState<string | null>(null)
  const [hasLoaded, setHasLoaded] = useState(false)
  const [currentTime, setCurrentTimeState] = useState(0)
  const [coverRgb, setCoverRgb] = useState<string | null>(null)
  const audioPlayerRef = useRef<PlayerUiHandle>(null)
  const playerRef = useRef<LocalAudioPlayer | null>(null)

  const coverUrl = !playbackSession.coverPath ? placeholderCoverSrc : apiUrl(`/public/share/${mediaItemShare.slug}/cover`)
  const isPlaying = playerState === 'PLAYING'
  const chapters = playbackSession.chapters || []
  const currentChapter = chapters.find((chapter) => chapter.start <= currentTime && currentTime < chapter.end)
  const coverAspectRatio = playbackSession.coverAspectRatio === Constants.BookCoverAspectRatio.STANDARD ? 1.6 : 1
  const isMobileLandscape = windowWidth > windowHeight && windowHeight < 450
  const availableCoverWidth = Math.min(450, windowWidth - 32)
  const availableCoverHeight = Math.min(450, windowHeight - 250)
  const coverWidth = availableCoverWidth * coverAspectRatio > availableCoverHeight ? availableCoverHeight / coverAspectRatio : availableCoverWidth
  const coverHeight = coverWidth * coverAspectRatio

  const setCurrentTime = (time: number) => {
    if (!audioPlayerRef.current) return
    // Update UI
    audioPlayerRef.current.setCurrentTime(time)
    setCurrentTimeState(time)
  }

  // The player callbacks and the key handler read the latest render through this ref.
  const live = useRef({ hasLoaded, isPlaying, jumpForwardAmount, jumpBackwardAmount })
  live.current = { hasLoaded, isPlaying, jumpForwardAmount, jumpBackwardAmount }
  const ready = () => (playerRef.current && live.current.hasLoaded ? playerRef.current : null)

  const play = () => ready()?.play()
  const pause = () => ready()?.pause()
  const seek = (time: number) => {
    const player = ready()
    if (!player) return
    player.seek(time, live.current.isPlaying)
    setCurrentTime(time)
  }
  const playPause = () => (live.current.isPlaying ? pause() : play())
  const jumpForward = () => {
    const player = ready()
    if (!player) return
    seek(Math.min(player.getCurrentTime() + (live.current.jumpForwardAmount || 10), player.getDuration()))
  }
  const jumpBackward = () => {
    const player = ready()
    if (!player) return
    seek(Math.max(player.getCurrentTime() - (live.current.jumpBackwardAmount || 10), 0))
  }
  const actions = useRef({ play, pause, seek, jumpForward, jumpBackward })
  actions.current = { play, pause, seek, jumpForward, jumpBackward }

  useEffect(() => {
    loadUserSettings()
    const player = new LocalAudioPlayer()
    playerRef.current = player
    let playInterval: ReturnType<typeof setInterval> | undefined
    let listeningTimeSinceSync = 0

    const startPlayInterval = () => {
      let lastTick = Date.now()
      clearInterval(playInterval)
      playInterval = setInterval(() => {
        const time = player.getCurrentTime()
        setCurrentTime(time)
        const exactTimeElapsed = (Date.now() - lastTick) / 1000
        lastTick = Date.now()
        listeningTimeSinceSync += exactTimeElapsed
        if (listeningTimeSinceSync >= 30) {
          listeningTimeSinceSync = 0
          console.log('Sending progress sync for time', time)
          sendShareProgress(mediaItemShare.slug, time)
        }
      }, 1000)
    }

    const stateChange = (state: string) => {
      setPlayerState(state)
      live.current.isPlaying = state === 'PLAYING'
      if (state === 'LOADED' || state === 'PLAYING') audioPlayerRef.current?.setDuration(player.getDuration())
      if (state === 'LOADED') {
        live.current.hasLoaded = true
        setHasLoaded(true)
      }
      if (state === 'PLAYING') startPlayInterval()
      else {
        clearInterval(playInterval)
        playInterval = undefined
      }
      if ('mediaSession' in navigator) navigator.mediaSession.playbackState = state === 'PLAYING' ? 'playing' : 'paused'
    }
    const timeupdate = (time: number) => setCurrentTime(time)
    const error = (err: unknown) => {
      console.error('Player error', err)
      toast.error('Failed to play audio on device')
    }
    const finished = () => console.log('Player finished')

    // The tracks' `contentUrl` is already `<base>/public/share/<slug>/track/<index>` (no session id, no token).
    const audioTracks = (playbackSession.audioTracks || []).map((track) => ({ ...track, relativeContentUrl: track.contentUrl }) as unknown as AudioTrack)
    player.set(null, audioTracks, false, playbackSession.currentTime || 0, false)
    player.on('stateChange', stateChange)
    player.on('timeupdate', timeupdate)
    player.on('error', error)
    player.on('finished', finished)

    // https://developer.mozilla.org/en-US/docs/Web/API/Media_Session_API
    if ('mediaSession' in navigator) {
      const init: MediaMetadataInit & { chapterInfo: { title: string; startTime: number }[] } = {
        title: playbackSession.displayTitle || 'No title',
        artist: playbackSession.displayAuthor || 'Unknown',
        artwork: [{ src: coverUrl }],
        chapterInfo: chapters.map((chapter) => ({ title: chapter.title, startTime: chapter.start }))
      }
      navigator.mediaSession.metadata = new MediaMetadata(init)
      navigator.mediaSession.setActionHandler('play', () => actions.current.play())
      navigator.mediaSession.setActionHandler('pause', () => actions.current.pause())
      navigator.mediaSession.setActionHandler('stop', () => actions.current.pause())
      navigator.mediaSession.setActionHandler('seekbackward', () => actions.current.jumpBackward())
      navigator.mediaSession.setActionHandler('seekforward', () => actions.current.jumpForward())
      navigator.mediaSession.setActionHandler('seekto', (e) => {
        if (e.seekTime !== null && e.seekTime !== undefined && !isNaN(e.seekTime)) actions.current.seek(e.seekTime)
      })
      navigator.mediaSession.setActionHandler('previoustrack', () => actions.current.jumpBackward())
      navigator.mediaSession.setActionHandler('nexttrack', () => actions.current.jumpForward())
    } else {
      console.warn('Media session not available')
    }

    // Legacy emitted `player-hotkey` itself (no default layout here) and did not skip focused inputs.
    const keyDown = (e: KeyboardEvent) => {
      if (!live.current.hasLoaded) return
      const name = hotkeyName(e)
      if (!name) return
      if (audioPlayerHotkeys.includes(name)) {
        bus.emit('player-hotkey', name as HotkeyName)
        e.preventDefault()
      }
    }
    window.addEventListener('keydown', keyDown)

    return () => {
      window.removeEventListener('keydown', keyDown)
      clearInterval(playInterval)
      player.destroy()
      playerRef.current = null
    }
    // One player per share page, like legacy `mounted`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const coverImageLoaded = (e: SyntheticEvent<HTMLImageElement>) => {
    if (!playbackSession.coverPath) return
    new FastAverageColor()
      .getColorAsync(e.currentTarget)
      .then((color) => {
        setCoverRgb(color.rgba)
        document.body.style.backgroundColor = color.hex
      })
      .catch((err: unknown) => console.log(err))
  }

  return (
    <BlankLayout>
      <div className="w-full max-w-full h-dvh max-h-dvh overflow-hidden" style={coverRgb ? { backgroundColor: coverRgb } : undefined}>
        <div className="w-screen h-screen absolute inset-0 pointer-events-none" style={{ background: 'linear-gradient(180deg, rgba(0, 0, 0, 0) 0%, rgba(38, 38, 38, 1) 80%)' }}></div>
        <div className="absolute inset-0 w-screen h-dvh flex items-center justify-center z-10">
          <div className="w-full p-2 sm:p-4 md:p-8">
            {!isMobileLandscape && (
              <div style={{ width: coverWidth + 'px', height: coverHeight + 'px' }} className="mx-auto overflow-hidden rounded-xl my-2">
                <img src={coverUrl} className="object-contain w-full h-full" onLoad={coverImageLoaded} />
              </div>
            )}
            <p className="text-2xl lg:text-3xl font-semibold text-center mb-1 line-clamp-2">{playbackSession.displayTitle || 'No title'}</p>
            {playbackSession.displayAuthor && <p className="text-lg lg:text-xl text-slate-400 font-semibold text-center mb-1 truncate">{playbackSession.displayAuthor}</p>}

            <div className="w-full pt-16">
              <PlayerUi ref={audioPlayerRef} chapters={chapters} currentChapter={currentChapter} paused={!isPlaying} loading={!hasLoaded} isPodcast={false} hideBookmarks hideSleepTimer onPlayPause={playPause} onJumpForward={jumpForward} onJumpBackward={jumpBackward} onSetVolume={(volume) => ready()?.setVolume(volume)} onSetPlaybackRate={(rate) => ready()?.setPlaybackRate(rate)} onSeek={seek} />
            </div>

            {mediaItemShare.isDownloadable && (
              <Tooltip direction="bottom" text={strings.LabelDownload} className="absolute top-0 left-0 m-4">
                <button aria-label="Download" className="text-gray-300 hover:text-white" onClick={() => downloadFile(apiUrl(`/public/share/${mediaItemShare.slug}/download`))}>
                  <span className="material-symbols text-2xl sm:text-3xl">download</span>
                </button>
              </Tooltip>
            )}
          </div>
        </div>
      </div>
    </BlankLayout>
  )
}
