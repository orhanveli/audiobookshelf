import { useRef, type MouseEvent } from 'react'
import type { Chapter } from '@/api/types/library-item'
import { secondsToTimestamp } from '@/lib/format'
import { useWindowSize } from '@/lib/use-window-size'

export interface PlayerTrackBarProps {
  loading?: boolean
  duration: number
  chapters: Chapter[]
  currentChapter?: Chapter | null
  playbackRate: number
  useChapterTrack: boolean
  currentTime: number
  bufferTime: number
  /** 0–1; 1 once the server reports the stream ready. */
  percentReady: number
  onSeek: (time: number) => void
}

/** `part / whole` as a CSS percentage; legacy set px widths from the measured track, which is the same share of it. */
const pct = (part: number, whole: number) => (whole && isFinite(part / whole) ? `${(part / whole) * 100}%` : '0px')

/**
 * Legacy `player/PlayerTrackBar.vue`: played / buffered / ready bars, chapter ticks and the hover timestamp. Widths are
 * derived from props instead of legacy's imperative `setCurrentTime` / `setBufferTime` / `setPercentageReady`.
 */
export function PlayerTrackBar({ loading, duration, chapters, currentChapter, playbackRate, useChapterTrack, currentTime, bufferTime, percentReady, onSeek }: PlayerTrackBarProps) {
  const { isMobile } = useWindowSize()
  const cursorRef = useRef<HTMLDivElement>(null)
  const hoverRef = useRef<HTMLDivElement>(null)
  const hoverTextRef = useRef<HTMLParagraphElement>(null)
  const hoverArrowRef = useRef<HTMLDivElement>(null)

  const rate = !playbackRate || isNaN(playbackRate) ? 1 : playbackRate
  const chapterStart = currentChapter?.start ?? 0
  const chapterDuration = currentChapter ? currentChapter.end - currentChapter.start : 0
  const trackDuration = useChapterTrack ? chapterDuration : duration
  const playedTime = useChapterTrack ? Math.max(0, currentTime - chapterStart) : currentTime
  const bufferedTime = useChapterTrack ? Math.max(0, bufferTime - chapterStart) : bufferTime

  const clickTrack = (e: MouseEvent<HTMLDivElement>) => {
    e.stopPropagation()
    if (loading) return
    const perc = e.nativeEvent.offsetX / e.currentTarget.clientWidth
    const baseTime = useChapterTrack ? chapterStart : 0
    const time = baseTime + perc * trackDuration
    if (isNaN(time) || time === null) {
      console.error('Invalid time', perc, time)
      return
    }
    onSeek(time)
  }

  const setOpacity = (opacity: string) => {
    for (const el of [hoverRef.current, hoverArrowRef.current, cursorRef.current]) if (el) el.style.opacity = opacity
  }

  const mousemoveTrack = (e: MouseEvent<HTMLDivElement>) => {
    if (isMobile) return
    const offsetX = e.nativeEvent.offsetX
    const track = e.currentTarget
    const trackWidth = track.clientWidth
    const trackOffsetLeft = track.getBoundingClientRect().left
    const baseTime = useChapterTrack ? chapterStart : 0
    const progressTime = (offsetX / trackWidth) * trackDuration
    const totalTime = baseTime + progressTime

    const hover = hoverRef.current
    if (hover) {
      const width = hover.clientWidth
      let posLeft = offsetX - width / 2
      if (posLeft + width + trackOffsetLeft > window.innerWidth) posLeft = window.innerWidth - width - trackOffsetLeft
      else if (posLeft < -trackOffsetLeft) posLeft = -trackOffsetLeft
      hover.style.left = posLeft + 'px'
    }
    if (hoverArrowRef.current) hoverArrowRef.current.style.left = offsetX - hoverArrowRef.current.clientWidth / 2 + 'px'
    if (hoverTextRef.current) {
      let hoverText = secondsToTimestamp(progressTime / rate)
      const chapter = chapters.find((ch) => ch.start <= totalTime && totalTime < ch.end)
      if (chapter?.title) hoverText += ` - ${chapter.title}`
      hoverTextRef.current.innerText = hoverText
    }
    if (cursorRef.current) cursorRef.current.style.left = offsetX - 1 + 'px'
    setOpacity('1')
  }

  return (
    <div className="relative">
      {/* Track */}
      <div data-testid="player-track" className="w-full h-2 bg-gray-700 relative cursor-pointer transform duration-100 hover:scale-y-125 overflow-hidden" onMouseMove={mousemoveTrack} onMouseLeave={() => setOpacity('0')} onClick={clickTrack}>
        <div className="h-full bg-gray-600 absolute top-0 left-0 pointer-events-none" style={{ width: `${percentReady * 100}%` }} />
        <div className="h-full bg-gray-500 absolute top-0 left-0 pointer-events-none" style={{ width: pct(bufferedTime, trackDuration) }} />
        <div data-testid="player-track-played" className="h-full bg-gray-200 absolute top-0 left-0 pointer-events-none" style={{ width: pct(playedTime, trackDuration) }} />
        <div ref={cursorRef} className="h-full w-0.5 bg-gray-50 absolute top-0 left-0 opacity-0 pointer-events-none" />
        {loading && <div className="h-full w-1/4 absolute left-0 top-0 loadingTrack pointer-events-none bg-white/25" />}
      </div>
      <div className={`w-full h-2 relative overflow-hidden ${useChapterTrack ? 'opacity-0' : ''}`}>
        {chapters.map((chap, index) => (
          <div key={index} style={{ left: pct(chap.start, duration) }} className="absolute top-0 w-px bg-white/30 h-1 pointer-events-none" />
        ))}
      </div>

      {/* Hover timestamp */}
      <div ref={hoverRef} className="absolute -top-8 left-0 bg-white text-black rounded-full opacity-0 pointer-events-none z-10">
        <p ref={hoverTextRef} className="text-xs font-mono text-center px-2 py-0.5 truncate whitespace-nowrap">
          00:00
        </p>
      </div>
      <div ref={hoverArrowRef} className="absolute -top-3 left-0 bg-white text-black rounded-full opacity-0 pointer-events-none">
        <div className="absolute -bottom-1.5 left-0 right-0 w-full flex justify-center">
          <div className="arrow-down" />
        </div>
      </div>
    </div>
  )
}
