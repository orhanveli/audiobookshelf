import { useState } from 'react'
import { useStrings } from '@/lib/i18n'
import { Btn } from '../../ui/Btn'
import { ToggleSwitch } from '../../ui/ToggleSwitch'
import { Tooltip } from '../../ui/Tooltip'
import { SortableRows } from '../../tables/library/SortableRows'
import type { LibraryTabProps } from './types'

interface Source {
  id: string
  name: string
  include: boolean
}

// Keys in legacy's declaration order.
const metadataSourceData: Source[] = [
  { id: 'folderStructure', name: 'Folder structure', include: true },
  { id: 'audioMetatags', name: 'Audio file meta tags OR ebook metadata', include: true },
  { id: 'nfoFile', name: 'NFO file', include: true },
  { id: 'txtFiles', name: 'desc.txt & reader.txt files', include: true },
  { id: 'opfFile', name: 'OPF file', include: true },
  { id: 'absMetadata', name: 'Audiobookshelf metadata file', include: true }
]

/** Legacy `init()`: the used sources in precedence order, unused ones on top, then the whole list reversed (highest priority first). */
export function initSources(metadataPrecedence: string[] = []): Source[] {
  const mapped = metadataPrecedence
    .map((id) => metadataSourceData.find((s) => s.id === id))
    .filter((s): s is Source => !!s)
    .map((s) => ({ ...s }))
  for (const source of metadataSourceData) if (!metadataPrecedence.includes(source.id)) mapped.unshift({ ...source, include: false })
  return mapped.reverse()
}

/** The `metadataPrecedence` setting for the list order: included ids, lowest priority first. */
export function precedenceOf(sources: Source[]): string[] {
  return sources
    .map((s) => (s.include ? s.id : null))
    .filter((s): s is string => !!s)
    .reverse()
}

/** Legacy `LibraryScannerSettings.vue`: the metadata order-of-precedence list. */
export function LibraryScannerSettings({ library, onUpdate }: LibraryTabProps) {
  const strings = useStrings()
  const [sources, setSources] = useState<Source[]>(() => initSources(library.settings?.metadataPrecedence))
  // Legacy numbered rows from the library prop's precedence, which only changes on init (the modal's copy), not while editing.
  const [numbering, setNumbering] = useState<string[]>(() => [...(library.settings?.metadataPrecedence || [])].reverse())

  const update = (next: Source[]) => {
    setSources(next)
    onUpdate({ settings: { metadataPrecedence: precedenceOf(next) } })
  }
  const firstActive = sources.findIndex((s) => s.include)
  const lastActive = sources.findLastIndex((s) => s.include)

  return (
    <div className="w-full h-full px-1 md:px-4 py-1 mb-4">
      <div className="flex items-center justify-between mb-2">
        <h2 className="text-base md:text-lg text-gray-200">{strings.HeaderMetadataOrderOfPrecedence}</h2>
        <Btn
          small
          onClick={() => {
            const reset = [...metadataSourceData].map((s) => ({ ...s })).reverse()
            setNumbering([...precedenceOf(reset)].reverse())
            update(reset)
          }}
        >
          {strings.ButtonResetToDefault}
        </Btn>
      </div>

      <div className="flex items-center justify-between md:justify-start mb-4">
        <p className="text-sm text-gray-300 pr-2">{strings.LabelMetadataOrderOfPrecedenceDescription}</p>
        <Tooltip text={strings.LabelClickForMoreInfo} className="inline-flex">
          <a href="https://audiobookshelf.org/docs/documentation/libraries/book-library/book-metadata" target="_blank" rel="noreferrer" className="inline-flex" aria-label={strings.LabelClickForMoreInfo}>
            <span className="material-symbols text-xl w-5">help_outline</span>
          </a>
        </Tooltip>
      </div>

      <SortableRows
        items={sources}
        onReorder={update}
        renderItem={(source, { handle, dragging }) => {
          const index = sources.findIndex((s) => s.id === source.id)
          const { ref, ...handleProps } = handle
          return (
            <ul className="list-none">
              <li className={`w-full px-2 flex items-center relative border border-white/10 ${source.include ? '' : 'opacity-50'} ${dragging ? 'opacity-50' : ''}`}>
                <span ref={ref} {...handleProps} className="material-symbols drag-handle text-xl text-gray-400 hover:text-gray-50 mr-2 md:mr-4">
                  reorder
                </span>
                <div className="text-center py-1 w-8 min-w-8">{source.include ? numbering.findIndex((s) => s === source.id) + 1 : ''}</div>
                <div className="grow inline-flex justify-between px-4 py-3">
                  {source.name} {source.include && (index === firstActive || index === lastActive) && <span className="px-2 italic font-semibold text-xs text-gray-400">{index === firstActive ? strings.LabelHighestPriority : strings.LabelLowestPriority}</span>}
                </div>
                <div className="px-2 opacity-100">
                  <ToggleSwitch value={source.include} offColor="error" label={source.name} onChange={(v) => update(sources.map((s) => (s.id === source.id ? { ...s, include: v } : s)))} />
                </div>
              </li>
            </ul>
          )
        }}
      />
    </div>
  )
}
