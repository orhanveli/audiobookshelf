import { useNavigate, useParams } from '@tanstack/react-router'
import { useState } from 'react'
import { useToolsItem } from '@/api/audiobook-tools'
import type { ExpandedBookItem, ToolsAudioFile } from '@/api/types/audiobook-tools'
import { SortableRows } from '@/components/tables/library/SortableRows'
import { Btn } from '@/components/ui/Btn'
import { LoadingIndicator } from '@/components/ui/LoadingIndicator'
import { ToggleSwitch } from '@/components/ui/ToggleSwitch'
import { bytesPretty, secondsToTimestamp } from '@/lib/format'
import { api } from '@/lib/http'
import { useStrings } from '@/lib/i18n'
import { toast } from '@/lib/toast'
import { usePlayerStore } from '@/stores/player'
import './edit.css'

type Row = ToolsAudioFile & { id: string; include: boolean }
type Sort = 'current' | 'track-filename' | 'metadata' | 'filename' | ''

const byNumber = (key: 'index' | 'trackNumFromMeta' | 'trackNumFromFilename') => (a: Row, b: Row) => (a[key] === null ? 1 : Number(a[key]) - Number(b[key]))

/** Legacy `pages/audiobook/_id/edit.vue` (the route's `beforeLoad` did its asyncData checks and loaded the item). */
export function Page() {
  const { id } = useParams({ strict: false }) as { id: string }
  return <TrackOrder libraryItemId={id} />
}

export function TrackOrder({ libraryItemId }: { libraryItemId: string }) {
  const libraryItem = useToolsItem<ExpandedBookItem>(libraryItemId).data
  return libraryItem ? <TrackOrderList libraryItem={libraryItem} /> : null
}

function TrackOrderList({ libraryItem }: { libraryItem: ExpandedBookItem }) {
  const strings = useStrings()
  const navigate = useNavigate()
  const streaming = usePlayerStore((s) => !!s.streamLibraryItem)
  // Legacy asyncData copied the audio files once; later item updates do not reach this list.
  const [files, setFiles] = useState<Row[]>(() => (libraryItem.media.audioFiles ?? []).map((af) => ({ ...af, id: af.ino, include: !af.exclude })))
  const [currentSort, setCurrentSort] = useState<Sort>('current')
  const [saving, setSaving] = useState(false)
  const numExcluded = files.filter((f) => !f.include).length

  const sortBy = (sort: Sort, compare: (a: Row, b: Row) => number) => {
    setFiles((fs) => [...fs].sort(compare))
    setCurrentSort(sort)
  }
  const sortByFilename = (a: Row, b: Row) => (a.metadata.filename || '').toLowerCase().localeCompare((b.metadata.filename || '').toLowerCase())

  // Legacy `includeToggled`: an excluded file goes to the top, an included one right after the excluded files.
  const includeToggled = (ino: string, include: boolean) => {
    setFiles((fs) => {
      const next = fs.map((f) => (f.ino === ino ? { ...f, include } : f))
      const newIndex = include ? next.filter((f) => !f.include).length : 0
      const [moved] = next.splice(
        next.findIndex((f) => f.ino === ino),
        1
      )
      next.splice(newIndex, 0, moved)
      return next
    })
  }

  const saveTracklist = async () => {
    const orderedFileData = files.map((file) => ({ index: file.index, filename: file.metadata.filename, ino: file.ino, exclude: !file.include }))
    setSaving(true)
    try {
      const data = await api.patch(`/api/items/${libraryItem.id}/tracks`, { orderedFileData })
      console.log('Finished patching files', data)
      setSaving(false)
      toast.success('Tracks Updated')
      void navigate({ to: '/item/$id', params: { id: libraryItem.id } })
    } catch (error) {
      console.error('Failed', error)
      setSaving(false)
    }
  }

  const sortHeader = (sort: Sort, label: string, onClick: () => void, width: string) => (
    <div className={`text-center px-4 ${width} flex items-center cursor-pointer text-white/40 hover:text-white/100`} onClick={onClick} onMouseDown={(e) => e.preventDefault()}>
      <span className="text-white">{label}</span>
      <span className={`material-symbols ml-1 ${currentSort === sort ? 'text-white/100 text-lg' : 'text-sm'}`}>{currentSort === sort ? 'expand_more' : 'unfold_more'}</span>
    </div>
  )

  return (
    <div id="page-wrapper" className={`bg-bg page overflow-hidden relative ${streaming ? 'streaming' : ''}`}>
      {saving && (
        <div className="absolute z-20 w-full h-full flex items-center justify-center">
          <LoadingIndicator />
        </div>
      )}
      <div className="w-full h-full overflow-y-auto p-8">
        <div className="w-full flex justify-between items-center pb-6 pt-2">
          <p className="text-lg">{strings.MessageDragFilesIntoTrackOrder}</p>
          <Btn color="bg-success" onClick={() => void saveTracklist()}>
            {strings.ButtonSaveTracklist}
          </Btn>
        </div>
        <div className="w-full flex items-center text-sm py-4 bg-primary border-l border-r border-t border-gray-600">
          <div className="text-center px-4 w-12">{strings.LabelNew}</div>
          {sortHeader('current', strings.LabelCurrent, () => sortBy('current', byNumber('index')), 'w-24')}
          {sortHeader('track-filename', strings.LabelTrackFromFilename, () => sortBy('track-filename', byNumber('trackNumFromFilename')), 'w-32')}
          {sortHeader('metadata', strings.LabelTrackFromMetadata, () => sortBy('metadata', byNumber('trackNumFromMeta')), 'w-32')}
          <div className="w-20 text-center">{strings.LabelDiscFromFilename}</div>
          <div className="w-20 text-center">{strings.LabelDiscFromMetadata}</div>
          {sortHeader('filename', strings.LabelFilename, () => sortBy('filename', sortByFilename), 'grow')}

          <div className="w-20 text-center">{strings.LabelSize}</div>
          <div className="w-20 text-center">{strings.LabelDuration}</div>
          <div className="w-56">{strings.LabelNotes}</div>
          <div className="w-40">{strings.LabelIncludeInTracklist}</div>
        </div>
        <SortableRows
          items={files}
          className="list-group border border-gray-600"
          isDraggable={(f) => f.include}
          onReorder={(next) => {
            setFiles(next)
            setCurrentSort('')
          }}
          renderItem={(audio, { handle }) => {
            const index = files.indexOf(audio)
            return (
              // Legacy's `item` class (the vuedraggable selector) is on SortableRows' wrapper; `exclude` stays here for the colours.
              <div {...handle} data-testid="track-row" className={`${audio.include ? '' : 'exclude '}w-full list-group-item flex items-center relative`}>
                <div className="text-center px-4 py-1 w-12 min-w-12">{audio.include ? index - numExcluded + 1 : -1}</div>
                <div className="text-center px-4 w-24 min-w-24">{audio.index}</div>
                <div className="text-center px-2 w-32 min-w-32">{audio.trackNumFromFilename}</div>
                <div className="text-center w-32 min-w-32">{audio.trackNumFromMeta}</div>
                <div className="truncate px-4 w-20 min-w-20">{audio.discNumFromFilename}</div>
                <div className="truncate px-4 w-20 min-w-20">{audio.discNumFromMeta}</div>
                <div className="truncate px-4 grow" data-testid="track-filename">
                  {audio.metadata.filename}
                </div>

                <div className="font-mono w-20 min-w-20 text-center text-xs">{bytesPretty(audio.metadata.size)}</div>
                <div className="font-mono w-20 min-w-20 text-center text-xs">{secondsToTimestamp(audio.duration)}</div>
                <div className="font-sans text-xs font-normal w-56 min-w-[224px]">{audio.error}</div>
                <div className="font-sans text-xs font-normal w-40 min-w-[160px] flex items-center justify-center">
                  <ToggleSwitch value={audio.include} offColor="error" onChange={(v) => includeToggled(audio.ino, v)} />
                </div>
              </div>
            )
          }}
        />
      </div>
    </div>
  )
}
