import type { MouseEvent } from 'react'
import { useBookCoverAspectRatio } from '@/api/libraries'
import { bus } from '@/lib/bus'
import { bytesPretty, elapsedPretty } from '@/lib/format'
import { useStrings } from '@/lib/i18n'
import { useUiStore } from '@/stores/ui'
import { BookCover } from '../../covers/BookCover'
import { Modal } from '../Modal'

const timeMarkerLinkRegex = /<a href="#([^"]*?\b\d{1,2}:\d{1,2}(?::\d{1,2})?)">(.*?)<\/a>/g
const timeMarkerRegex = /\b\d{1,2}:\d{1,2}(?::\d{1,2})?\b/g

const convertToSeconds = (time: string) =>
  time
    .split(':')
    .map(Number)
    .reduce((acc, part) => acc * 60 + part, 0)
const marker = (seconds: number, text: string) => `<span class="time-marker cursor-pointer text-blue-400 hover:text-blue-300" data-time="${seconds}">${text}</span>`

/** Legacy `parseDescription`: time-marker links and bare `h:mm(:ss)` times become clickable spans (a linked time is wrapped twice, like legacy). */
export function parseDescription(description: string): string {
  return description
    .replace(timeMarkerLinkRegex, (match, _href: string, displayTime: string) => {
      // Legacy threw here when the link text has no time (ledger row); the link is not turned into a marker.
      const time = displayTime.match(timeMarkerRegex)?.[0]
      return time ? marker(convertToSeconds(time), displayTime) : match
    })
    .replace(timeMarkerRegex, (match) => marker(convertToSeconds(match), match))
}

/** Legacy `components/modals/podcast/ViewEpisode.vue`. Mounted once by GlobalModals; it reads `useUiStore().modals.viewEpisode`. */
export function ViewEpisode() {
  const strings = useStrings()
  const slot = useUiStore((s) => s.modals.viewEpisode)
  const bookCoverAspectRatio = useBookCoverAspectRatio()
  const libraryItem = slot?.libraryItem ?? null
  const episode = slot?.episode
  const metadata = libraryItem?.mediaType === 'podcast' ? libraryItem.media.metadata : null
  // Episode show notes are HTML from the server (sanitized there on write, legacy `htmlSanitizer`); rendered like legacy `v-html`.
  const description = parseDescription(episode?.description || '')

  const handleDescriptionClick = (e: MouseEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement
    if (!target.matches('span.time-marker')) return
    const time = parseInt(target.dataset.time ?? '')
    if (!isNaN(time) && libraryItem) bus.emit('play-item', { episodeId: episode?.id, libraryItemId: libraryItem.id, startTime: time })
    e.preventDefault()
  }

  return (
    <Modal
      open={!!slot}
      onOpenChange={(open) => !open && useUiStore.getState().closeGlobalModal('viewEpisode')}
      name="podcast-episode-view-modal"
      title={strings.LabelEpisode}
      width={800}
      height="unset"
      outerContent={
        <div className="absolute top-0 left-0 p-5 w-2/3 overflow-hidden">
          <p className="text-3xl text-white truncate">{strings.LabelEpisode}</p>
        </div>
      }
    >
      <div className="p-4 w-full text-sm rounded-lg bg-bg shadow-lg border border-black-300 relative overflow-y-auto" style={{ maxHeight: '80vh' }}>
        <div className="flex mb-4">
          <div className="w-12 h-12">
            <BookCover libraryItem={libraryItem} width={48} bookCoverAspectRatio={bookCoverAspectRatio} />
          </div>
          <div className="grow px-2">
            <p className="text-base mb-1">{metadata?.title}</p>
            <p className="text-xs text-gray-300">{metadata?.author}</p>
          </div>
        </div>
        <p dir="auto" className="text-lg font-semibold mb-6">
          {episode?.title || 'No Episode Title'}
        </p>
        {description ? <div dir="auto" className="default-style less-spacing" onClick={handleDescriptionClick} dangerouslySetInnerHTML={{ __html: description }} /> : <p className="mb-2">{strings.MessageNoDescription}</p>}

        <div className="w-full h-px bg-white/5 my-4" />

        <div className="flex items-center">
          <div className="grow">
            <p className="font-semibold text-xs mb-1">{strings.LabelFilename}</p>
            <p className="mb-2 text-xs">{episode?.audioFile?.metadata?.filename || ''}</p>
          </div>
          <div className="grow">
            <p className="font-semibold text-xs mb-1">{strings.LabelSize}</p>
            <p className="mb-2 text-xs">{bytesPretty(episode?.audioFile?.metadata?.size || 0)}</p>
          </div>
          <div className="grow">
            <p className="font-semibold text-xs mb-1">{strings.LabelDuration}</p>
            <p className="mb-2 text-xs">{elapsedPretty(episode?.duration || 0)}</p>
          </div>
        </div>
      </div>
    </Modal>
  )
}
