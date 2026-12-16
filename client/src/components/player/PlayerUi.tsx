import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react'
import type { Chapter } from '@/api/types/library-item'
import type { AudioBookmark } from '@/api/types/user'
import { bus } from '@/lib/bus'
import { Constants, Hotkeys, type HotkeyName } from '@/lib/constants'
import { secondsToTimestamp } from '@/lib/format'
import { getString, useStrings } from '@/lib/i18n'
import { usePlayerStore } from '@/stores/player'
import { updateUserSettings, useUserSettings } from '@/stores/user-settings'
import { PlaybackSpeedControl } from '../controls/PlaybackSpeedControl'
import { VolumeControl, type VolumeControlHandle } from '../controls/VolumeControl'
import { ChaptersModal } from '../modals/ChaptersModal'
import { PlayerSettingsModal } from '../modals/PlayerSettingsModal'
import { Tooltip } from '../ui/Tooltip'
import { PlayerPlaybackControls } from './PlayerPlaybackControls'
import { PlayerTrackBar } from './PlayerTrackBar'
import './PlayerUi.css'

/** Legacy `player/PlayerUi.vue` props and emits (Task 14's share page uses it too). */
export interface PlayerUiProps {
  loading?: boolean
  paused?: boolean
  chapters?: Chapter[]
  currentChapter?: Chapter | null
  bookmarks?: AudioBookmark[]
  sleepTimerSet?: boolean
  sleepTimerRemaining?: number
  sleepTimerType?: string | null
  isPodcast?: boolean
  hideBookmarks?: boolean
  hideSleepTimer?: boolean
  hasNextItemInQueue?: boolean
  onPlayPause: () => void
  onJumpForward: () => void
  onJumpBackward: () => void
  onSetVolume: (volume: number) => void
  onSetPlaybackRate: (rate: number) => void
  onSeek: (time: number) => void
  onNextItemInQueue?: () => void
  onClose?: () => void
  onShowBookmarks?: () => void
  onShowSleepTimer?: () => void
  onShowPlayerQueueItems?: () => void
}

/** Legacy `$refs.audioPlayer` methods its parent calls. */
export interface PlayerUiHandle {
  setCurrentTime(time: number): void
  setDuration(duration: number): void
  setBufferTime(time: number): void
  setStreamReady(): void
  prevChapter(): void
  nextChapter(): void
  checkUpdateChapterTrack(): void
}

const prevent = (e: { preventDefault(): void }) => e.preventDefault()
const noChapters: Chapter[] = []
const noBookmarks: AudioBookmark[] = []

export const PlayerUi = forwardRef<PlayerUiHandle, PlayerUiProps>(function PlayerUi(props, ref) {
  const { loading, paused, chapters = noChapters, currentChapter, bookmarks = noBookmarks, sleepTimerSet, sleepTimerRemaining = 0, sleepTimerType, isPodcast, hideBookmarks, hideSleepTimer, hasNextItemInQueue } = props
  const strings = useStrings()
  const volumeRef = useRef<VolumeControlHandle>(null)
  const [volume, setVolumeState] = useState(1)
  const [playbackRate, setPlaybackRateState] = useState(1)
  const [showChaptersModal, setShowChaptersModal] = useState(false)
  const [showPlayerSettingsModal, setShowPlayerSettingsModal] = useState(false)
  const [currentTime, setCurrentTimeState] = useState(0)
  const [duration, setDurationState] = useState(0)
  const [bufferTime, setBufferTimeState] = useState(0)
  const [percentReady, setPercentReady] = useState(0)
  const [timestamp, setTimestamp] = useState('00:00:00')

  const playerQueueItems = usePlayerStore((s) => s.queueItems)
  const isFullscreen = usePlayerStore((s) => s.isFullscreen)
  const settingsPlaybackRate = useUserSettings((s) => s.settings.playbackRate)
  const useChapterTrackSetting = useUserSettings((s) => s.settings.useChapterTrack)
  const playbackRateIncrementDecrement = useUserSettings((s) => s.settings.playbackRateIncrementDecrement)

  const useChapterTrack = chapters.length ? !!useChapterTrackSetting : false
  const currentChapterStart = currentChapter?.start ?? 0
  const currentChapterDuration = currentChapter ? currentChapter.end - currentChapter.start : 0
  const currentChapterIndex = currentChapter ? chapters.findIndex((ch) => ch.id === currentChapter.id) : 0
  const hasNextChapter = chapters.length ? currentChapterIndex < chapters.length - 1 : false

  const sleepTimerRemainingString = (() => {
    if (sleepTimerType === Constants.SleepTimerTypes.CHAPTER) return 'EoC'
    const rounded = Math.round(sleepTimerRemaining)
    if (rounded < 90) return `${rounded}s`
    const minutesRounded = Math.round(rounded / 60)
    if (minutesRounded <= 90) return `${minutesRounded}m`
    return `${Math.round(minutesRounded / 60)}h`
  })()

  const timeRemaining = useChapterTrack && currentChapter ? (currentChapterDuration - (currentTime - currentChapter.start)) / playbackRate : (duration - currentTime) / playbackRate
  const timeRemainingPretty = timeRemaining < 0 ? secondsToTimestamp(timeRemaining * -1) : '-' + secondsToTimestamp(timeRemaining)
  const progressPercent = (() => {
    const d = useChapterTrack ? currentChapterDuration : duration
    // Legacy `Math.max(x)` with one argument: no clamp.
    const t = useChapterTrack ? currentTime - currentChapterStart : currentTime
    if (!d) return 0
    return Math.round((100 * t) / d)
  })()

  const timestampFor = (time: number, rate: number) => secondsToTimestamp((useChapterTrack ? Math.max(0, time - currentChapterStart) : time) / rate)

  // Legacy `playbackRate` / `useChapterTrack` watchers: only on a change, so the mount (twice under StrictMode) keeps 00:00:00.
  const watched = useRef({ playbackRate, useChapterTrack })
  useEffect(() => {
    if (watched.current.playbackRate === playbackRate && watched.current.useChapterTrack === useChapterTrack) return
    watched.current = { playbackRate, useChapterTrack }
    setTimestamp(timestampFor(currentTime, playbackRate))
    // Watchers only: currentTime updates go through setCurrentTime.
  }, [playbackRate, useChapterTrack])

  const setPlaybackRate = (rate: number) => props.onSetPlaybackRate(rate)
  const seek = (time: number) => props.onSeek(time)

  const prevChapter = () => {
    if (!currentChapter || currentChapterIndex === 0) return seek(0)
    const timeInCurrentChapter = currentTime - currentChapter.start
    if (timeInCurrentChapter <= 3 && chapters[currentChapterIndex - 1]) seek(chapters[currentChapterIndex - 1].start)
    else seek(currentChapter.start)
  }
  const goToNext = () => {
    if (hasNextChapter) seek(chapters[currentChapterIndex + 1].start)
    else if (hasNextItemInQueue) props.onNextItemInQueue?.()
  }

  const latest = useRef({ prevChapter, goToNext, currentTime, playbackRate })
  latest.current = { prevChapter, goToNext, currentTime, playbackRate }
  const timestampForRef = useRef(timestampFor)
  timestampForRef.current = timestampFor

  useImperativeHandle(ref, () => ({
    setCurrentTime(time) {
      setCurrentTimeState(time)
      setTimestamp(timestampForRef.current(time, latest.current.playbackRate))
    },
    setDuration: setDurationState,
    setBufferTime: setBufferTimeState,
    setStreamReady: () => setPercentReady(1),
    prevChapter: () => latest.current.prevChapter(),
    nextChapter: () => latest.current.goToNext(),
    // Legacy assigned to its `useChapterTrack` computed here (a Vue warning, no effect); it is derived from the chapters.
    checkUpdateChapterTrack: () => {}
  }))

  // Legacy `init` on mount: the saved rate goes to the parent.
  useEffect(() => {
    const rate = useUserSettings.getState().settings.playbackRate || 1
    setPlaybackRateState(rate)
    setPlaybackRate(rate)
    // Mount only.
  }, [])

  // Legacy `user-settings` listener: a saved rate that differs from the shown one goes to the parent (the shown one is not changed).
  const lastSettingsRate = useRef(settingsPlaybackRate)
  useEffect(() => {
    if (lastSettingsRate.current === settingsPlaybackRate) return
    lastSettingsRate.current = settingsPlaybackRate
    if (settingsPlaybackRate && latest.current.playbackRate !== settingsPlaybackRate) setPlaybackRate(settingsPlaybackRate)
  }, [settingsPlaybackRate])

  const setVolume = (v: number) => {
    setVolumeState(v)
    props.onSetVolume(v)
  }
  const showChapters = () => {
    if (!chapters.length) return
    setShowChaptersModal((v) => !v)
  }
  const changePlaybackRate = (rate: number) => {
    setPlaybackRateState(rate)
    setPlaybackRate(rate)
  }
  /** Legacy precedence `a + b || 0.1` kept (ledger). */
  const increasePlaybackRate = () => {
    if (playbackRate >= 10) return
    changePlaybackRate(Number((playbackRate + playbackRateIncrementDecrement || 0.1).toFixed(2)))
  }
  const decreasePlaybackRate = () => {
    if (playbackRate <= 0.5) return
    changePlaybackRate(Number((playbackRate - playbackRateIncrementDecrement || 0.1).toFixed(2)))
  }
  const closePlayer = () => {
    if (isFullscreen) {
      usePlayerStore.getState().setIsFullscreen(false)
      return
    }
    if (loading) return
    props.onClose?.()
  }

  const hotkey = (action: HotkeyName) => {
    const k = Hotkeys.AudioPlayer
    if (action === k.PLAY_PAUSE) props.onPlayPause()
    else if (action === k.JUMP_FORWARD) props.onJumpForward()
    else if (action === k.JUMP_BACKWARD) props.onJumpBackward()
    else if (action === k.VOLUME_UP) {
      if (volume < 1) setVolume(Math.min(1, volume + 0.1))
    } else if (action === k.VOLUME_DOWN) {
      if (volume > 0) setVolume(Math.max(0, volume - 0.1))
    } else if (action === k.MUTE_UNMUTE) volumeRef.current?.toggleMute()
    else if (action === k.SHOW_CHAPTERS) showChapters()
    else if (action === k.INCREASE_PLAYBACK_RATE) increasePlaybackRate()
    else if (action === k.DECREASE_PLAYBACK_RATE) decreasePlaybackRate()
    else if (action === k.CLOSE) closePlayer()
  }
  const hotkeyRef = useRef(hotkey)
  hotkeyRef.current = hotkey
  useEffect(() => bus.on('player-hotkey', (name) => hotkeyRef.current(name)), [])

  const click = (fn?: () => void) => (e: { stopPropagation(): void }) => {
    e.stopPropagation()
    fn?.()
  }

  return (
    <div className="w-full -mt-6">
      <div className="w-full relative mb-1">
        <div className="absolute -top-10 lg:top-0 right-0 lg:right-2 flex items-center h-full">
          <PlaybackSpeedControl
            value={playbackRate}
            onChange={changePlaybackRate}
            onCommit={(rate) => {
              setPlaybackRate(rate)
              updateUserSettings({ playbackRate: rate })
            }}
            playbackRateIncrementDecrement={playbackRateIncrementDecrement}
            className="mx-2 block"
          />

          <Tooltip html direction="bottom" text={strings.LabelVolume}>
            <VolumeControl ref={volumeRef} value={volume} onChange={setVolume} className="mx-2 hidden sm:block" />
          </Tooltip>

          {!hideSleepTimer && (
            <Tooltip html direction="top" text={strings.LabelSleepTimer}>
              <button aria-label={strings.LabelSleepTimer} className="text-gray-300 hover:text-white mx-1 lg:mx-2" onMouseDown={prevent} onMouseUp={prevent} onClick={click(props.onShowSleepTimer)}>
                {!sleepTimerSet ? (
                  <span className="material-symbols text-2xl">snooze</span>
                ) : (
                  <div className="flex items-center">
                    <span className="material-symbols text-lg text-warning">snooze</span>
                    <p className="text-sm sm:text-lg text-warning font-semibold text-center px-0.5 sm:pb-0.5 sm:min-w-8">{sleepTimerRemainingString}</p>
                  </div>
                )}
              </button>
            </Tooltip>
          )}

          {!isPodcast && !hideBookmarks && (
            <Tooltip html direction="top" text={strings.LabelViewBookmarks}>
              <button aria-label={strings.LabelViewBookmarks} className="text-gray-300 hover:text-white mx-1 lg:mx-2" onMouseDown={prevent} onMouseUp={prevent} onClick={click(props.onShowBookmarks)}>
                <span className="material-symbols text-2xl">{bookmarks.length ? 'bookmarks' : 'bookmark_border'}</span>
              </button>
            </Tooltip>
          )}

          {!!chapters.length && (
            <Tooltip html direction="top" text={strings.LabelViewChapters}>
              <button aria-label={strings.LabelViewChapters} className="text-gray-300 hover:text-white mx-1 lg:mx-2" onMouseDown={prevent} onMouseUp={prevent} onClick={click(showChapters)}>
                <span className="material-symbols text-2xl">format_list_bulleted</span>
              </button>
            </Tooltip>
          )}

          {!!playerQueueItems.length && (
            <Tooltip html direction="top" text={strings.LabelViewQueue}>
              <button aria-label={strings.LabelViewQueue} className="outline-hidden text-gray-300 mx-1 lg:mx-2 hover:text-white" onMouseDown={prevent} onMouseUp={prevent} onClick={click(props.onShowPlayerQueueItems)}>
                <span className="material-symbols text-2.5xl sm:text-3xl">playlist_play</span>
              </button>
            </Tooltip>
          )}

          <Tooltip html direction="top" text={strings.LabelViewPlayerSettings}>
            <button aria-label={strings.LabelViewPlayerSettings} className="outline-hidden text-gray-300 mx-1 lg:mx-2 hover:text-white" onMouseDown={prevent} onMouseUp={prevent} onClick={click(() => setShowPlayerSettingsModal((v) => !v))}>
              <span className="material-symbols text-2xl sm:text-2.5xl">settings_slow_motion</span>
            </button>
          </Tooltip>
        </div>

        <PlayerPlaybackControls loading={loading} seekLoading={false} paused={paused} hasNextChapter={hasNextChapter} hasNextItemInQueue={hasNextItemInQueue} onPrevChapter={prevChapter} onNext={goToNext} onJumpForward={props.onJumpForward} onJumpBackward={props.onJumpBackward} onPlayPause={props.onPlayPause} />
      </div>

      <PlayerTrackBar loading={loading} chapters={chapters} duration={duration} currentChapter={currentChapter} playbackRate={playbackRate} useChapterTrack={useChapterTrack} currentTime={currentTime} bufferTime={bufferTime} percentReady={percentReady} onSeek={seek} />

      <div className="relative flex items-center justify-between">
        <div className="grow flex items-center">
          <p data-testid="player-current-time" className="font-mono text-xxs sm:text-sm text-gray-100 pointer-events-auto">
            {timestamp}
          </p>
          <p className="font-mono text-sm hidden sm:block text-gray-100 pointer-events-auto">&nbsp;/&nbsp;{progressPercent}%</p>
        </div>
        <div className="absolute left-1/2 transform -translate-x-1/2">
          <p className="text-xs sm:text-sm text-gray-300 pt-0.5 px-2 truncate">
            {currentChapter?.title || ''} {useChapterTrack && <span className="text-xs text-gray-400">&nbsp;({getString('LabelPlayerChapterNumberMarker', [currentChapterIndex + 1, chapters.length])})</span>}
          </p>
        </div>
        <div className="grow flex items-center justify-end">
          <p data-testid="player-time-remaining" className="font-mono text-xxs sm:text-sm text-gray-100 pointer-events-auto">
            {timeRemainingPretty}
          </p>
        </div>
      </div>

      <ChaptersModal
        open={showChaptersModal}
        onOpenChange={setShowChaptersModal}
        currentChapter={currentChapter}
        playbackRate={playbackRate}
        chapters={chapters}
        onSelect={(chapter) => {
          seek(chapter.start)
          setShowChaptersModal(false)
        }}
      />

      <PlayerSettingsModal open={showPlayerSettingsModal} onOpenChange={setShowPlayerSettingsModal} />
    </div>
  )
})
