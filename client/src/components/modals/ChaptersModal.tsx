import { useEffect, useRef } from 'react'
import type { Chapter } from '@/api/types/library-item'
import { cn } from '@/lib/cn'
import { elapsedPrettyExtended, secondsToTimestamp } from '@/lib/format'
import { useStrings } from '@/lib/i18n'
import { Modal } from './Modal'
import './ChaptersModal.css'

export interface ChaptersModalProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  chapters: Chapter[]
  currentChapter?: Chapter | null
  playbackRate: number
  onSelect: (chapter: Chapter) => void
}

/** Legacy `modals/ChaptersModal.vue`: the chapter list, current one highlighted and scrolled to the middle. */
export function ChaptersModal({ open, onOpenChange, chapters, currentChapter, playbackRate, onSelect }: ChaptersModalProps) {
  const strings = useStrings()
  const containerRef = useRef<HTMLDivElement>(null)
  const rate = !playbackRate || isNaN(playbackRate) ? 1 : playbackRate
  const currentChapterId = currentChapter?.id ?? null
  const currentChapterStart = (currentChapter?.start || 0) / rate

  // Legacy `updated` while open: keep the current chapter in the middle.
  useEffect(() => {
    if (!open || currentChapterId === null || !containerRef.current) return
    const currChapterEl = document.getElementById(`chapter-row-${currentChapterId}`)
    if (currChapterEl) containerRef.current.scrollTo?.({ top: currChapterEl.offsetTop - containerRef.current.clientHeight / 2 })
  })

  return (
    <Modal open={open} onOpenChange={onOpenChange} name="chapters" ariaLabel={strings.LabelChapters} width={600} height="unset">
      <div id="chapter-modal-wrapper" ref={containerRef} className="w-full rounded-lg bg-bg box-shadow-md overflow-y-auto overflow-x-hidden" style={{ maxHeight: '80vh' }}>
        {chapters.map((chap) => (
          <div key={chap.id} id={`chapter-row-${chap.id}`} className={cn('flex items-center px-6 py-3 justify-start cursor-pointer relative', chap.id === currentChapterId ? 'bg-yellow-400/20 hover:bg-yellow-400/10' : chap.end / rate <= currentChapterStart ? 'bg-success/10 hover:bg-success/5' : 'hover:bg-primary/10')} onClick={() => onSelect(chap)}>
            <p className="chapter-title truncate text-sm md:text-base">{chap.title}</p>
            <span className="font-mono text-xxs sm:text-xs text-gray-400 pl-2 whitespace-nowrap">{elapsedPrettyExtended((chap.end - chap.start) / rate)}</span>
            <span className="grow" />
            <span className="font-mono text-xs sm:text-sm text-gray-300">{secondsToTimestamp(chap.start / rate)}</span>

            <div className="w-0.5 h-full absolute top-0 left-0 bg-yellow-400" style={{ display: chap.id === currentChapterId ? undefined : 'none' }} />
          </div>
        ))}
      </div>
    </Modal>
  )
}
