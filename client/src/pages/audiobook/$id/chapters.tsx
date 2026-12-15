import { Link, useParams } from '@tanstack/react-router'
import { useEffect, useRef, useState, type MouseEvent } from 'react'
import { closePreviewSession, startPreviewSession, useToolsItem } from '@/api/audiobook-tools'
import type { ChapterLookupData, ChapterLookupResponse, ExpandedBookItem } from '@/api/types/audiobook-tools'
import type { AudioTrackJson } from '@/api/types/player'
import { Modal } from '@/components/modals/Modal'
import { Btn } from '@/components/ui/Btn'
import { Checkbox } from '@/components/ui/Checkbox'
import { Dropdown } from '@/components/ui/Dropdown'
import { LoadingIndicator } from '@/components/ui/LoadingIndicator'
import { TextInput } from '@/components/ui/TextInput'
import { TextInputWithLabel } from '@/components/ui/TextInputWithLabel'
import { TimePicker } from '@/components/ui/TimePicker'
import { Tooltip } from '@/components/ui/Tooltip'
import { Alert } from '@/components/widgets/Alert'
import { LoadingSpinner } from '@/components/widgets/LoadingSpinner'
import { routerBasePath } from '@/config'
import { applyChapterData, applyChapterNamesOnly, bulkChapters, checkChapters, chaptersFromTracks, detectBulkPattern, formatNumberWithPadding, removeBrandingFromData, shiftChapterTimes, singleChapterFromInput, toggleLock, type BulkPattern, type EditorChapter } from '@/lib/chapter-editor'
import { secondsToTimestamp } from '@/lib/format'
import { api } from '@/lib/http'
import { getString, useStrings, type StringKey } from '@/lib/i18n'
import { useSocketEvent } from '@/lib/socket'
import { toast } from '@/lib/toast'
import AudioTrack from '@/players/AudioTrack'
import { usePlayerStore } from '@/stores/player'
import { useUiStore } from '@/stores/ui'

const audibleRegions = ['US', 'CA', 'UK', 'AU', 'FR', 'DE', 'JP', 'IT', 'IN', 'ES']

/** Legacy `pages/audiobook/_id/chapters.vue` (the route's `beforeLoad` did its asyncData checks and loaded the item). */
export function Page() {
  const { id } = useParams({ strict: false }) as { id: string }
  return <ChaptersEditor libraryItemId={id} />
}

export function ChaptersEditor({ libraryItemId }: { libraryItemId: string }) {
  const { data: libraryItem, refetch } = useToolsItem<ExpandedBookItem>(libraryItemId)
  return libraryItem ? <Chapters libraryItem={libraryItem} reload={refetch} /> : null
}

interface Editor {
  newChapters: EditorChapter[]
  hasChanges: boolean
}

function Chapters({ libraryItem, reload }: { libraryItem: ExpandedBookItem; reload: () => Promise<{ data?: ExpandedBookItem; isError: boolean; error: unknown }> }) {
  const strings = useStrings()
  const streaming = usePlayerStore((s) => !!s.streamLibraryItem)
  const media = libraryItem.media
  const title = media.metadata.title
  // Legacy read `media.duration` as is; a book without audio has none.
  const mediaDuration = media.duration ?? NaN
  const mediaDurationRounded = Math.round(mediaDuration)
  const chapters = media.chapters ?? []
  const tracks = media.tracks ?? []
  const audioTracks = (media.audioFiles ?? []).filter((af) => !af.exclude)
  const msgs = { firstNotZero: strings.MessageChapterErrorFirstNotZero, startLtPrev: strings.MessageChapterErrorStartLtPrev, startGteDuration: strings.MessageChapterErrorStartGteDuration }
  const check = (next: EditorChapter[], saved = chapters): Editor => {
    const r = checkChapters(next, saved, mediaDuration, msgs)
    return { newChapters: r.chapters, hasChanges: r.hasChanges }
  }
  /** Legacy `initChapters`: the saved chapters, or one empty chapter over the whole book. */
  const initial = (item: ExpandedBookItem): Editor => {
    const saved = item.media.chapters ?? []
    const copies: EditorChapter[] = saved.length ? saved.map((c) => ({ ...c })) : [{ id: 0, start: 0, end: item.media.duration ?? NaN, title: '' }]
    return check(copies, saved)
  }

  const [{ newChapters, hasChanges }, setEditor] = useState<Editor>(() => initial(libraryItem))
  const [lockedChapters, setLockedChapters] = useState<Set<number>>(() => new Set())
  const lastSelectedLockIndex = useRef<number | null>(null)
  const [showShiftTimes, setShowShiftTimes] = useState(false)
  const [shiftAmount, setShiftAmount] = useState<string | number>(0)
  const [showSecondInputs, setShowSecondInputs] = useState(false)
  const [saving, setSaving] = useState(false)
  // Chapter lookup modal
  const [showFindChaptersModal, setShowFindChaptersModal] = useState(false)
  const [asinInput, setAsinInput] = useState<string | null>(media.metadata.asin || null)
  const [regionInput, setRegionInput] = useState(() => localStorage.getItem('audibleRegion') || 'US')
  const [findingChapters, setFindingChapters] = useState(false)
  const [chapterData, setChapterData] = useState<ChapterLookupData | null>(null)
  const [asinError, setAsinError] = useState<string | null>(null)
  const [removeBranding, setRemoveBranding] = useState(false)
  // Bulk chapter input and modal
  const [bulkChapterInput, setBulkChapterInput] = useState('')
  const [showBulkChapterModal, setShowBulkChapterModal] = useState(false)
  const [bulkChapterCount, setBulkChapterCount] = useState<string | number>(1)
  const [detectedPattern, setDetectedPattern] = useState<BulkPattern | null>(null)
  // Chapter preview: legacy's own <audio>, fed from a preview session instead of `contentUrl?token=` (P4-R27)
  const [selectedChapterId, setSelectedChapterId] = useState<number | null>(null)
  const [isLoadingChapter, setIsLoadingChapter] = useState(false)
  const [isPlayingChapter, setIsPlayingChapter] = useState(false)
  const [currentTrackIndex, setCurrentTrackIndex] = useState(0)
  const [elapsedTime, setElapsedTime] = useState(0)
  /** `run` drops a session that arrives after the preview was stopped. */
  const preview = useRef<{ run: number; sessionId: string | null; audio: HTMLAudioElement | null; trackIndex: number; trackOffset: number }>({ run: 0, sessionId: null, audio: null, trackIndex: 0, trackOffset: 0 })

  const update = (fn: (cs: EditorChapter[]) => EditorChapter[]) => setEditor((s) => check(fn(s.newChapters)))
  const setField = (id: number, patch: Partial<EditorChapter>) => setEditor((s) => ({ ...s, newChapters: s.newChapters.map((c) => (c.id === id ? { ...c, ...patch } : c)) }))
  const allChaptersLocked = newChapters.length > 0 && newChapters.every((c) => lockedChapters.has(c.id))

  const getAudioTrackForTime = (time: unknown) => {
    if (typeof time !== 'number') return null
    return tracks.find((at) => time >= at.startOffset && time < at.startOffset + at.duration) ?? null
  }

  // Legacy `${id}_updated`: a newly set ASIN fills the lookup input (the item itself is replaced by the global socket handler).
  useSocketEvent('item_updated', (item) => {
    if (item.id !== libraryItem.id || item.mediaType !== 'book') return
    if (item.media.metadata.asin && media.metadata.asin !== item.media.metadata.asin) setAsinInput(item.media.metadata.asin)
  })

  /** Legacy `destroyAudioEl`, plus closing the preview session. */
  const destroyAudioEl = () => {
    const p = preview.current
    p.run++
    if (p.audio) {
      p.audio.pause()
      // Drop the source and reload so the browser stops downloading the track.
      p.audio.removeAttribute('src')
      p.audio.load()
      p.audio.remove()
      p.audio = null
    }
    if (p.sessionId) void closePreviewSession(p.sessionId)
    p.sessionId = null
    setSelectedChapterId(null)
    setIsPlayingChapter(false)
    setIsLoadingChapter(false)
  }
  const destroyAudioElRef = useRef(destroyAudioEl)
  destroyAudioElRef.current = destroyAudioEl
  useEffect(() => () => destroyAudioElRef.current(), [])

  // Legacy `startElapsedTimeTracking` / `stopElapsedTimeTracking` (legacy restarted it at each track change; it runs from the first `play` here).
  useEffect(() => {
    if (!isPlayingChapter) return
    const playStartTime = Date.now()
    setElapsedTime(0)
    const interval = setInterval(() => setElapsedTime(Math.floor((Date.now() - playStartTime) / 1000)), 100)
    return () => {
      clearInterval(interval)
      setElapsedTime(0)
    }
  }, [isPlayingChapter])

  /** Legacy `playTrackAtTime`: one <audio> for the whole preview, the next track on `ended`. */
  const playTrackAtTime = (audioTrack: AudioTrackJson, trackOffset: number) => {
    const p = preview.current
    if (!p.sessionId) return
    setCurrentTrackIndex(audioTrack.index)
    p.trackIndex = audioTrack.index
    p.trackOffset = trackOffset
    if (!p.audio) {
      const audioEl = document.createElement('audio')
      audioEl.id = 'chapter-audio'
      document.body.appendChild(audioEl)
      // A stopped or replaced preview's element can still finish loading; it must never play (legacy race, fixed: P4-R29).
      const isCurrent = () => p.audio === audioEl
      audioEl.addEventListener('loadeddata', () => {
        if (!isCurrent()) return
        audioEl.currentTime = p.trackOffset
        audioEl.play().catch((error: unknown) => console.error('Failed to play chapter preview', error))
      })
      audioEl.addEventListener('play', () => {
        if (!isCurrent()) return
        setIsLoadingChapter(false)
        setIsPlayingChapter(true)
      })
      audioEl.addEventListener('ended', () => {
        if (!isCurrent()) return
        const nextTrack = tracks.find((t) => t.index === p.trackIndex + 1)
        if (nextTrack) playTrackAtTime(nextTrack, 0)
        else destroyAudioElRef.current()
      })
      p.audio = audioEl
    }
    p.audio.src = new AudioTrack(audioTrack, p.sessionId, routerBasePath).relativeContentUrl
  }

  const playChapter = async (chapter: EditorChapter) => {
    if (selectedChapterId === chapter.id) {
      if (isLoadingChapter) return
      if (isPlayingChapter) return destroyAudioEl()
    }
    if (selectedChapterId !== null) destroyAudioEl()
    const audioTrack = getAudioTrackForTime(chapter.start)
    if (!audioTrack) {
      console.error('No audio track found for chapter', chapter)
      return
    }
    setSelectedChapterId(chapter.id)
    setIsLoadingChapter(true)
    const p = preview.current
    const run = ++p.run
    const session = await startPreviewSession(libraryItem.id)
    if (run !== p.run) {
      if (session) void closePreviewSession(session.id)
      return
    }
    if (!session) return destroyAudioEl()
    p.sessionId = session.id
    playTrackAtTime(audioTrack, Number(chapter.start) - audioTrack.startOffset)
  }

  const adjustChapterStartTime = (chapter: EditorChapter) => {
    const elapsed = elapsedTime
    update((cs) => cs.map((c) => (c.id === chapter.id ? { ...c, start: Number(c.start) + elapsed } : c)))
    toast.success(strings.ToastChapterStartTimeAdjusted.replace('{0}', String(elapsed)))
    destroyAudioEl()
  }

  const incrementChapterTime = (chapter: EditorChapter, amount: number) => {
    const start = Number(chapter.start)
    if (chapter.id === 0 && start + amount < 0) return
    if (start + amount >= mediaDuration) return
    update((cs) => cs.map((c) => (c.id === chapter.id ? { ...c, start: Math.max(0, start + amount) } : c)))
  }

  const toggleChapterLock = (chapter: EditorChapter, e: MouseEvent) => {
    const lastIndex = lastSelectedLockIndex.current
    setLockedChapters((locked) => toggleLock(locked, chapter.id, e.shiftKey, lastIndex))
    lastSelectedLockIndex.current = chapter.id
  }

  const addChapter = (chapter: EditorChapter) => update((cs) => [...cs.slice(0, chapter.id + 1), { id: chapter.id + 1, start: chapter.start, end: chapter.end, title: '' }, ...cs.slice(chapter.id + 1)])

  const removeChapter = (chapter: EditorChapter) => {
    if (lockedChapters.has(chapter.id)) {
      toast.warning(strings.ToastChapterLocked)
      return
    }
    update((cs) => cs.filter((c) => c.id !== chapter.id))
  }

  const setChaptersFromTracks = () => {
    setEditor(check(chaptersFromTracks(audioTracks)))
    setLockedChapters(new Set())
  }

  const shiftTimes = () => {
    const shifted = shiftChapterTimes(newChapters, lockedChapters, shiftAmount, mediaDuration)
    if (shifted === 'all-locked') toast.warning(strings.ToastChaptersAllLocked)
    else if (shifted) setEditor(check(shifted))
  }

  const reloadLibraryItem = async () => {
    const res = await reload()
    if (res.isError || !res.data) {
      console.error('Failed to reload library item', res.error)
      toast.error(strings.ToastFailedToLoadData)
      return
    }
    setEditor(initial(res.data))
    setLockedChapters(new Set())
  }

  const initChapters = () => {
    setEditor(initial(libraryItem))
    setLockedChapters(new Set())
  }

  const saveChapters = async () => {
    const checked = check(newChapters).newChapters
    // Legacy set each end while it walked the list, so ends before an error stay set.
    for (let i = 0; i < checked.length; i++) {
      if (checked[i].error || !checked[i].title) {
        setEditor((s) => ({ ...s, newChapters: checked }))
        toast.error(checked[i].error ? strings.ToastChaptersHaveErrors : strings.ToastChaptersMustHaveTitles)
        return
      }
      const next = checked[i + 1]
      checked[i] = { ...checked[i], end: next ? Number(next.start) : mediaDuration }
    }
    setEditor((s) => ({ ...s, newChapters: checked }))
    setSaving(true)
    try {
      const data = await api.post<{ updated?: boolean }>(`/api/items/${libraryItem.id}/chapters`, { chapters: checked })
      setSaving(false)
      if (data.updated) {
        toast.success(strings.ToastChaptersUpdated)
        void reloadLibraryItem()
      } else toast.info(strings.MessageNoUpdatesWereNecessary)
    } catch (error) {
      setSaving(false)
      console.error('Failed to update chapters', error)
      toast.error(strings.ToastFailedToUpdate)
    }
  }

  const removeAllChapters = async () => {
    setSaving(true)
    try {
      const data = await api.post<{ updated?: boolean }>(`/api/items/${libraryItem.id}/chapters`, { chapters: [] })
      if (data.updated) {
        toast.success(strings.ToastChaptersRemoved)
        void reloadLibraryItem()
      } else toast.info(strings.MessageNoUpdatesWereNecessary)
    } catch (error) {
      console.error('Failed to remove chapters', error)
      toast.error(strings.ToastRemoveFailed)
    } finally {
      setSaving(false)
    }
  }

  const confirm = (message: string, then: () => void) =>
    useUiStore.getState().showConfirm({
      message,
      callback: (confirmed) => {
        if (confirmed) then()
      },
      type: 'yesNo'
    })

  const findChapters = async () => {
    if (!asinInput) {
      toast.error(strings.ToastAsinRequired)
      return
    }
    if (regionInput !== localStorage.getItem('audibleRegion')) localStorage.setItem('audibleRegion', regionInput)
    setFindingChapters(true)
    setChapterData(null)
    setAsinError(null) // used to show warning about audible vs amazon ASIN
    try {
      const data = await api.get<ChapterLookupResponse>('/api/search/chapters', { query: { asin: asinInput, region: regionInput } })
      setFindingChapters(false)
      if ('error' in data) setAsinError(getString(data.stringKey as StringKey))
      else setChapterData(removeBranding ? removeBrandingFromData(data) : data)
    } catch (error) {
      setFindingChapters(false)
      console.error('Failed to get chapter data', error)
      toast.error(strings.ToastFailedToLoadData)
      setShowFindChaptersModal(false)
    }
  }

  const closeLookup = (next: EditorChapter[]) => {
    setShowFindChaptersModal(false)
    setChapterData(null)
    setEditor(check(next))
  }

  const handleBulkChapterAdd = () => {
    const input = bulkChapterInput.trim()
    if (!input) return
    const pattern = detectBulkPattern(input)
    if (pattern) {
      setDetectedPattern(pattern)
      setBulkChapterCount(1)
      setShowBulkChapterModal(true)
    } else {
      update((cs) => singleChapterFromInput(cs, input, mediaDuration))
      setBulkChapterInput('')
    }
  }

  const addBulkChapters = () => {
    const count = parseInt(String(bulkChapterCount))
    if (!count || count < 1 || count > 150) {
      toast.error(strings.ToastBulkChapterInvalidCount)
      return
    }
    if (!detectedPattern) return
    update((cs) => bulkChapters(cs, detectedPattern, count, mediaDuration))
    setBulkChapterInput('')
    setShowBulkChapterModal(false)
    setDetectedPattern(null)
  }

  const pattern = (n: number) => (detectedPattern ? `${detectedPattern.before}${formatNumberWithPadding(n, detectedPattern)}${detectedPattern.after}` : '')

  return (
    <div id="page-wrapper" className={`bg-bg page overflow-y-auto relative ${streaming ? 'streaming' : ''}`}>
      <div className="flex items-center py-4 px-4 max-w-7xl mx-auto">
        <Link to="/item/$id" params={{ id: libraryItem.id }} className="hover:underline">
          <h1 className="text-lg lg:text-xl">{title}</h1>
        </Link>
        <button className="w-7 h-7 flex items-center justify-center mx-4 hover:scale-110 duration-100 transform text-gray-200 hover:text-white" onClick={() => useUiStore.getState().openGlobalModal({ kind: 'editItem', libraryItem })}>
          <span className="material-symbols text-base">edit</span>
        </button>
        <div className="grow hidden md:block" />
        <p className="text-base hidden md:block">{strings.LabelDuration}:</p>
        <p className="text-base font-mono ml-4 hidden md:block">{secondsToTimestamp(mediaDurationRounded)}</p>
      </div>

      <div className="flex flex-wrap-reverse min-[1120px]:flex-nowrap justify-center py-4 px-4">
        <div className="w-full max-w-3xl py-4">
          <div className="flex items-center">
            <div className="w-12 hidden min-w-[1120px]:block" />
            <p className="text-lg mb-4 font-semibold">{strings.HeaderChapters}</p>
            <div className="grow" />
            <Checkbox value={showSecondInputs} onChange={setShowSecondInputs} checkboxBg="primary" small labelClass="text-sm text-gray-200 pl-1" label={strings.LabelShowSeconds} className="mx-2" />
            <div className="w-32 hidden min-[1120px]:block" />
          </div>
          <div className="flex items-center mb-3 py-1 -mx-1">
            <div className="w-12 hidden min-[1120px]:block" />
            {chapters.length > 0 && (
              <Btn color="bg-primary" small className="mx-1 whitespace-nowrap" onClick={(e) => (e.stopPropagation(), confirm(strings.MessageConfirmRemoveAllChapters, () => void removeAllChapters()))}>
                {strings.ButtonRemoveAll}
              </Btn>
            )}
            {newChapters.length > 1 && (
              <Btn color={showShiftTimes ? 'bg-bg' : 'bg-primary'} className="mx-1 whitespace-nowrap" small onClick={() => setShowShiftTimes(!showShiftTimes)}>
                {strings.ButtonShiftTimes}
              </Btn>
            )}
            <Btn color="bg-primary" small className={newChapters.length > 1 ? 'mx-1' : undefined} onClick={() => setShowFindChaptersModal(true)}>
              {strings.ButtonLookup}
            </Btn>
            <div className="grow" />
            {hasChanges && (
              <Btn small className="mx-1" onClick={(e) => (e.stopPropagation(), confirm(strings.MessageResetChaptersConfirm, initChapters))}>
                {strings.ButtonReset}
              </Btn>
            )}
            {hasChanges && (
              <Btn color="bg-success" className="mx-1" disabled={!hasChanges} small onClick={() => void saveChapters()}>
                {strings.ButtonSave}
              </Btn>
            )}
            <div className="w-32 hidden min-[1120px]:block" />
          </div>

          <div className="overflow-hidden">
            {showShiftTimes && (
              <div className="flex mb-4" data-testid="shift-times">
                <div className="w-12 hidden lg:block" />
                <div className="grow">
                  <div className="flex items-center">
                    <p className="text-sm mb-1 font-semibold pr-2">{strings.LabelTimeToShift}</p>
                    <div style={{ height: '30px' }} className="max-w-20">
                      <TextInput value={shiftAmount} onChange={setShiftAmount} type="number" className="h-full" />
                    </div>
                    <Btn color="bg-primary" className="mx-1" small onClick={shiftTimes}>
                      {strings.ButtonAdd}
                    </Btn>
                    <div className="grow" />
                    <span className="material-symbols text-gray-200 hover:text-white cursor-pointer" onClick={() => setShowShiftTimes(false)}>
                      expand_less
                    </span>
                  </div>
                  <p className="text-xs py-1.5 text-gray-300 max-w-md">{strings.NoteChapterEditorTimes}</p>
                </div>
                <div className="w-32 hidden lg:block" />
              </div>
            )}
          </div>

          <div className="flex text-xs uppercase text-gray-300 font-semibold mb-2">
            <div className="w-8 min-w-8 md:w-12 md:min-w-12"></div>
            <div className="w-38 min-w-38 md:w-40 md:min-w-40 px-1 pl-8">{strings.LabelStart}</div>
            <div className="grow px-1 min-w-54">{strings.LabelTitle}</div>
            <div className="w-7 min-w-7 px-1 flex items-center justify-center">
              <Tooltip html text={allChaptersLocked ? strings.TooltipUnlockAllChapters : strings.TooltipLockAllChapters} direction="bottom">
                <button
                  aria-label={allChaptersLocked ? strings.TooltipUnlockAllChapters : strings.TooltipLockAllChapters}
                  className={`w-7 h-7 rounded-full flex items-center justify-center cursor-pointer transition-colors duration-150 ${allChaptersLocked ? 'text-orange-400 hover:text-orange-300' : 'text-gray-300 hover:text-white'}`}
                  onClick={() => setLockedChapters(allChaptersLocked ? new Set() : new Set([...lockedChapters, ...newChapters.map((c) => c.id)]))}
                >
                  <span className="material-symbols text-xl">{allChaptersLocked ? 'lock' : 'lock_open'}</span>
                </button>
              </Tooltip>
            </div>
            <div className="w-32"></div>
          </div>
          {newChapters.map((chapter) => {
            const start = Number(chapter.start)
            const isLocked = lockedChapters.has(chapter.id)
            const isSelected = selectedChapterId === chapter.id
            const cannotSubtract = chapter.id === 0 && start - 1 < 0
            const cannotAdd = start + 1 >= mediaDuration
            return (
              <div key={chapter.id} className="flex py-1">
                <div className="w-8 min-w-8 md:w-12 md:min-w-12">#{chapter.id + 1}</div>
                <div className="w-38 min-w-38 md:w-40 md:min-w-40 px-1">
                  <div className="flex items-center gap-1">
                    <Tooltip html text={strings.TooltipSubtractOneSecond} direction="bottom">
                      <button aria-label={strings.TooltipSubtractOneSecond} className={`w-6 h-6 rounded-full flex items-center justify-center text-gray-300 hover:text-white transform hover:scale-110 duration-150 flex-shrink-0 ${cannotSubtract ? 'opacity-50 cursor-not-allowed' : ''}`} disabled={cannotSubtract} onClick={() => incrementChapterTime(chapter, -1)}>
                        <span className="material-symbols text-sm">remove</span>
                      </button>
                    </Tooltip>

                    <div className="flex-1 min-w-0" data-testid="chapter-start">
                      {showSecondInputs ? (
                        <TextInput value={chapter.start} type="number" className="text-xs" onChange={(v) => setField(chapter.id, { start: v })} onCommit={() => update((cs) => cs)} />
                      ) : (
                        <TimePicker className="text-xs" value={chapter.start} showThreeDigitHour={mediaDuration >= 360000} onChange={(seconds) => update((cs) => cs.map((c) => (c.id === chapter.id ? { ...c, start: seconds } : c)))} />
                      )}
                    </div>

                    <Tooltip html text={strings.TooltipAddOneSecond} direction="bottom">
                      <button aria-label={strings.TooltipAddOneSecond} className={`w-6 h-6 rounded-full flex items-center justify-center text-gray-300 hover:text-white transform hover:scale-110 duration-150 flex-shrink-0 ${cannotAdd ? 'opacity-50 cursor-not-allowed' : ''}`} disabled={cannotAdd} onClick={() => incrementChapterTime(chapter, 1)}>
                        <span className="material-symbols text-sm">add</span>
                      </button>
                    </Tooltip>
                  </div>
                </div>
                <div className="grow px-1" data-testid="chapter-title">
                  <TextInput value={chapter.title} className="text-xs min-w-52" onChange={(v) => setField(chapter.id, { title: v })} onCommit={() => update((cs) => cs)} />
                </div>
                <div className="w-7 min-w-7 px-1 py-1">
                  <div className="flex items-center justify-center">
                    <Tooltip html text={isLocked ? strings.TooltipUnlockChapter : strings.TooltipLockChapter} direction="bottom">
                      <button aria-label={isLocked ? strings.TooltipUnlockChapter : strings.TooltipLockChapter} className={`w-7 h-7 rounded-full flex items-center justify-center transform hover:scale-110 duration-150 flex-shrink-0 ${isLocked ? 'text-orange-400 hover:text-orange-300' : 'text-gray-300 hover:text-white'}`} onClick={(e) => toggleChapterLock(chapter, e)}>
                        <span className="material-symbols text-base">{isLocked ? 'lock' : 'lock_open'}</span>
                      </button>
                    </Tooltip>
                  </div>
                </div>
                <div className="w-32 min-w-32 px-2 py-1">
                  <div className="flex items-center">
                    <Tooltip html text={strings.MessageRemoveChapter} direction="bottom">
                      {newChapters.length > 1 && (
                        <button aria-label={strings.MessageRemoveChapter} className="w-7 h-7 rounded-full flex items-center justify-center text-gray-300 hover:text-error transform hover:scale-110 duration-150" onClick={() => removeChapter(chapter)}>
                          <span className="material-symbols text-base">delete</span>
                        </button>
                      )}
                    </Tooltip>

                    <Tooltip html text={strings.MessageInsertChapterBelow} direction="bottom">
                      <button aria-label={strings.MessageInsertChapterBelow} className="w-7 h-7 rounded-full flex items-center justify-center text-gray-300 hover:text-success transform hover:scale-110 duration-150" onClick={() => addChapter(chapter)}>
                        <span className="material-symbols text-lg">add_row_below</span>
                      </button>
                    </Tooltip>
                    <Tooltip html text={isSelected && isPlayingChapter ? strings.MessagePauseChapter : strings.MessagePlayChapter} direction="bottom">
                      <button
                        aria-label={isSelected && isPlayingChapter ? strings.MessagePauseChapter : strings.MessagePlayChapter}
                        disabled={!getAudioTrackForTime(chapter.start)}
                        className="w-7 h-7 rounded-full flex items-center justify-center text-gray-300 hover:text-white transform hover:scale-110 duration-150 disabled:opacity-50 disabled:cursor-not-allowed"
                        onClick={() => void playChapter(chapter)}
                      >
                        {isSelected && isLoadingChapter ? <LoadingSpinner /> : isSelected && isPlayingChapter ? <span className="material-symbols text-base">pause</span> : <span className="material-symbols text-xl">play_arrow</span>}
                      </button>
                    </Tooltip>
                    {isSelected && (isPlayingChapter || isLoadingChapter) && (
                      <Tooltip html text={strings.TooltipAdjustChapterStart} direction="bottom">
                        <div className="ml-2 text-xs text-gray-300 font-mono min-w-10 cursor-pointer hover:text-white transition-colors duration-150" onClick={() => adjustChapterStartTime(chapter)}>
                          {elapsedTime}s
                        </div>
                      </Tooltip>
                    )}
                    {chapter.error && (
                      <Tooltip text={chapter.error} direction="left">
                        <button className="w-7 h-7 rounded-full flex items-center justify-center text-error">
                          <span className="material-symbols text-lg">error_outline</span>
                        </button>
                      </Tooltip>
                    )}
                  </div>
                </div>
              </div>
            )
          })}
          <div className="flex items-center mt-4 mb-2">
            <div className="w-8 min-w-8 md:w-12 md:min-w-12"></div>
            <div className="w-38 min-w-38 md:w-40 md:min-w-40 px-1"></div>
            <div className="flex items-center gap-2 grow px-1">
              <TextInput value={bulkChapterInput} onChange={setBulkChapterInput} placeholder={strings.PlaceholderBulkChapterInput} className="text-xs grow min-w-52" onKeyUp={(e) => e.key === 'Enter' && handleBulkChapterAdd()} />
            </div>
            <div className="w-39 min-w-39 px-1 py-1">
              <Tooltip html text={strings.TooltipAddChapters} direction="bottom" className="inline-block align-middle">
                <button className={`w-5 h-5 rounded-full flex items-center justify-center text-gray-300 hover:text-success transform hover:scale-110 duration-150 flex-shrink-0 ${!bulkChapterInput.trim() ? 'opacity-50 cursor-not-allowed' : ''}`} aria-label={strings.TooltipAddChapters} disabled={!bulkChapterInput.trim()} onClick={handleBulkChapterAdd}>
                  <span className="material-symbols text-lg">add</span>
                </button>
              </Tooltip>
            </div>
          </div>
        </div>

        <div className="w-full max-w-3xl min-[1120px]:max-w-xl py-4 px-2">
          <div className="flex items-center mb-4 py-1">
            <p className="text-lg font-semibold">{strings.HeaderAudioTracks}</p>
            <div className="grow" />
            <Btn small onClick={setChaptersFromTracks}>
              {strings.ButtonSetChaptersFromTracks}
            </Btn>
            <Tooltip html text={strings.MessageSetChaptersFromTracksDescription} direction="top" className="flex items-center mx-1 cursor-default">
              <span className="material-symbols text-xl text-gray-200">info</span>
            </Tooltip>
          </div>
          <div className="flex text-xs uppercase text-gray-300 font-semibold mb-2">
            <div className="grow min-[1120px]:max-w-64 xl:max-w-sm">{strings.LabelFilename}</div>
            <div className="w-20">{strings.LabelDuration}</div>
            <div className="w-20 hidden md:block text-center">{strings.HeaderChapters}</div>
          </div>
          {audioTracks.map((track) => (
            <div key={track.ino} className={`flex items-center py-2 ${currentTrackIndex === track.index && isPlayingChapter ? 'bg-success/10' : ''}`}>
              <div className="pr-2 grow min-[1120px]:max-w-64 xl:max-w-sm">
                <p className="text-xs truncate">{track.metadata.filename}</p>
              </div>
              <div className="w-20" style={{ minWidth: '80px' }}>
                <p className="text-xs font-mono text-gray-200">{secondsToTimestamp(Math.round(track.duration), false, true)}</p>
              </div>
              <div className="w-20 hidden md:flex justify-center" style={{ minWidth: '80px' }}>
                {(track.chapters || []).length > 0 && <span className="material-symbols text-success text-sm">check</span>}
              </div>
            </div>
          ))}
        </div>
      </div>

      {saving && (
        <div className="w-full h-full absolute top-0 left-0 bottom-0 right-0 z-30 bg-black/25 flex items-center justify-center">
          <LoadingIndicator />
        </div>
      )}

      <Modal
        open={showFindChaptersModal}
        onOpenChange={setShowFindChaptersModal}
        name="edit-book"
        title={strings.HeaderFindChapters}
        width={500}
        processing={findingChapters}
        outerContent={
          <div className="absolute top-0 left-0 p-5 w-2/3 overflow-hidden pointer-events-none">
            <p className="text-3xl text-white truncate pointer-events-none">{strings.HeaderFindChapters}</p>
          </div>
        }
      >
        <div className="w-full h-full max-h-full text-sm rounded-lg bg-bg shadow-lg border border-black-300 relative">
          {!chapterData ? (
            <div className="flex flex-col items-center justify-center p-20">
              <div className="relative">
                <div className="flex items-end space-x-2">
                  <TextInputWithLabel value={asinInput} onChange={(v) => setAsinInput(v.trim())} label="ASIN" className="flex-grow" />
                  {/* Legacy `w-20 max-w-20` was added to Dropdown's own `w-full`, and `w-full` won: cn() would drop it, so pass what applied. */}
                  <Dropdown value={regionInput} onChange={setRegionInput} label={strings.LabelRegion} small items={audibleRegions} className="w-full max-w-20" />
                  <Btn color="bg-primary" onClick={() => void findChapters()}>
                    {strings.ButtonSearch}
                  </Btn>
                </div>
                <div className="mt-4">
                  <Checkbox value={removeBranding} onChange={setRemoveBranding} label={strings.LabelRemoveAudibleBranding} small checkboxBg="bg" labelClass="pl-2 text-base text-sm" />
                </div>
                <div className="absolute left-0 mt-1.5 text-error text-s h-5">
                  {asinError && <p>{asinError}</p>}
                  {asinError && <p>{strings.MessageAsinCheck}</p>}
                </div>
                <div className="invisible mt-1 text-xs"></div>
              </div>
            </div>
          ) : (
            <div className="w-full p-4">
              <div className="flex mb-4">
                <button className="w-7 h-7 rounded-full flex items-center justify-center text-gray-300 hover:text-white flex-shrink-0" aria-label={strings.ButtonBack} onClick={() => setChapterData(null)}>
                  <span className="material-symbols text-lg">arrow_back</span>
                </button>
                <p>
                  {strings.LabelDurationFound} <span className="font-semibold">{secondsToTimestamp(chapterData.runtimeLengthSec)}</span>
                  <br />
                  <span className={`font-semibold ${chapters.length !== chapterData.chapters.length ? 'text-warning' : ''}`}>{chapterData.chapters.length}</span> {strings.LabelChaptersFound}
                </p>
                <div className="grow" />
                <p>
                  {strings.LabelYourAudiobookDuration}: <span className="font-semibold">{secondsToTimestamp(mediaDurationRounded)}</span>
                  <br />
                  Your audiobook has <span className={`font-semibold ${chapters.length !== chapterData.chapters.length ? 'text-warning' : ''}`}>{chapters.length}</span> chapters
                </p>
              </div>
              {chapterData.runtimeLengthSec > mediaDurationRounded ? (
                <Alert type="warning" className="mb-2">
                  {strings.MessageYourAudiobookDurationIsShorter}
                </Alert>
              ) : chapterData.runtimeLengthSec < mediaDurationRounded ? (
                <Alert type="warning" className="mb-2">
                  {strings.MessageYourAudiobookDurationIsLonger}
                </Alert>
              ) : null}

              <div className="flex py-0.5 text-xs font-semibold uppercase text-gray-300 mb-1">
                <div className="w-24 px-2">{strings.LabelStart}</div>
                <div className="grow px-2">{strings.LabelTitle}</div>
              </div>
              <div className="w-full max-h-80 overflow-y-auto my-2">
                {chapterData.chapters.map((chapter, index) => (
                  <div key={index} className={`flex py-0.5 text-xs ${chapter.startOffsetSec > mediaDuration ? 'bg-error/20' : chapter.startOffsetSec + chapter.lengthMs / 1000 > mediaDuration ? 'bg-warning/20' : index % 2 === 0 ? 'bg-primary/30' : ''}`}>
                    <div className="w-24 min-w-24 px-2">
                      <p className="font-mono">{secondsToTimestamp(chapter.startOffsetSec)}</p>
                    </div>
                    <div className="grow px-2">
                      <p className="truncate max-w-sm">{chapter.title}</p>
                    </div>
                  </div>
                ))}
              </div>
              {chapterData.runtimeLengthSec > mediaDurationRounded && (
                <div className="w-full pt-2">
                  <div className="flex items-center">
                    <div className="w-2 h-2 bg-warning/50" />
                    <p className="pl-2">{strings.MessageChapterEndIsAfter}</p>
                  </div>
                  <div className="flex items-center">
                    <div className="w-2 h-2 bg-error/50" />
                    <p className="pl-2">{strings.MessageChapterStartIsAfter}</p>
                  </div>
                </div>
              )}
              <div className="flex items-center pt-2 justify-between">
                <div className="flex items-center gap-2">
                  <Btn small color="bg-primary" onClick={() => closeLookup(applyChapterNamesOnly(newChapters, chapterData.chapters, lockedChapters))}>
                    {strings.ButtonMapChapterTitles}
                  </Btn>
                  <Tooltip html text={strings.MessageMapChapterTitles} direction="top" className="flex items-center">
                    <span className="material-symbols text-xl text-gray-200">info</span>
                  </Tooltip>
                </div>
                <Btn small color="bg-success" onClick={() => closeLookup(applyChapterData(newChapters, chapterData.chapters, lockedChapters, mediaDuration))}>
                  {strings.ButtonApplyChapters}
                </Btn>
              </div>
            </div>
          )}
        </div>
      </Modal>

      <Modal
        open={showBulkChapterModal}
        onOpenChange={setShowBulkChapterModal}
        name="bulk-chapters"
        title={strings.HeaderBulkChapterModal}
        width={400}
        outerContent={
          <div className="absolute top-0 left-0 p-5 w-2/3 overflow-hidden pointer-events-none">
            <p className="text-3xl text-white truncate pointer-events-none">{strings.HeaderBulkChapterModal}</p>
          </div>
        }
      >
        <div className="w-full h-full max-h-full text-sm rounded-lg bg-bg shadow-lg border border-black-300 relative p-6">
          <div className="flex flex-col space-y-8">
            <p className="text-base">{strings.MessageBulkChapterPattern}</p>

            {detectedPattern && (
              <div className="text-sm text-gray-400 bg-gray-800 p-2 rounded">
                <strong>{strings.LabelDetectedPattern}</strong> "{pattern(detectedPattern.startingNumber)}"
                <br />
                <strong>{strings.LabelNextChapters}</strong> "{pattern(detectedPattern.startingNumber + 1)}", "{pattern(detectedPattern.startingNumber + 2)}", etc.
              </div>
            )}
            <div className="flex px-1 items-center">
              <label className="text-base font-medium">{strings.LabelNumberOfChapters}</label>
              <div className="grow" />
              <div className="w-14" style={{ height: '2em' }}>
                <TextInput value={bulkChapterCount} onChange={setBulkChapterCount} type="number" min="1" className="h-full" onKeyUp={(e) => e.key === 'Enter' && addBulkChapters()} />
              </div>
            </div>
            <div className="flex px-1 items-center">
              <Btn small onClick={() => setShowBulkChapterModal(false)}>
                {strings.ButtonCancel}
              </Btn>
              <div className="grow" />
              <Btn small color="bg-success" onClick={addBulkChapters}>
                {strings.ButtonAddChapters}
              </Btn>
            </div>
          </div>
        </div>
      </Modal>
    </div>
  )
}
