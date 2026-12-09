import { useRef, useState } from 'react'
import { useLibrary } from '@/api/libraries'
import type { FilterData } from '@/api/types/library'
import { cn } from '@/lib/cn'
import { decode, encode } from '@/lib/encode'
import { getString, useStrings } from '@/lib/i18n'
import { isAdminOrUp, userCan } from '@/lib/permissions'
import { useClickOutside } from '@/lib/use-click-outside'
import { useLibraryStore } from '@/stores/library'
import { useSession } from '@/stores/session'
import { SelectorIcon } from './FilterSelect'

export interface LibraryFilterSelectProps {
  value: string
  /** Legacy `v-model` input. */
  onChange: (value: string) => void
  /** Legacy `@change`. */
  onCommit?: (value: string) => void
  /** The series tab's filters. */
  isSeries?: boolean
  className?: string
}

interface FilterItem {
  text: string
  textPlural?: string
  value: string
  sublist?: boolean
}

type Named = { id: string; name: string }

/** Legacy `components/controls/LibraryFilterSelect.vue`: the bookshelf toolbar filter with its sublists. */
export function LibraryFilterSelect({ value, onChange, onCommit, isSeries, className }: LibraryFilterSelectProps) {
  const strings = useStrings()
  const user = useSession((s) => s.user)
  const currentLibraryId = useLibraryStore((s) => s.currentLibraryId)
  const libraryData = useLibrary(currentLibraryId).data
  const filterData: Partial<FilterData> = libraryData?.filterdata || {}
  const isPodcast = libraryData?.library.mediaType === 'podcast'
  const [showMenu, setShowMenu] = useState(false)
  const [sublist, setSublist] = useState<string | null>(null)
  const wrapperRef = useRef<HTMLDivElement>(null)

  const selectedItemSublist = value?.includes('.') ? value.split('.')[0] : null

  useClickOutside(wrapperRef, () => {
    if (!selectedItemSublist) setSublist(null)
    setShowMenu(false)
  })

  const seriesItems: FilterItem[] = [
    { text: strings.LabelAll, value: 'all' },
    { text: strings.LabelGenre, textPlural: strings.LabelGenres, value: 'genres', sublist: true },
    { text: strings.LabelTag, textPlural: strings.LabelTags, value: 'tags', sublist: true },
    { text: strings.LabelAuthor, textPlural: strings.LabelAuthors, value: 'authors', sublist: true },
    { text: strings.LabelNarrator, textPlural: strings.LabelNarrators, value: 'narrators', sublist: true },
    { text: strings.LabelPublisher, textPlural: strings.LabelPublishers, value: 'publishers', sublist: true },
    { text: strings.LabelLanguage, textPlural: strings.LabelLanguages, value: 'languages', sublist: true },
    { text: strings.LabelSeriesProgress, value: 'progress', sublist: true }
  ]
  const bookItems: FilterItem[] = [
    { text: strings.LabelAll, value: 'all' },
    { text: strings.LabelGenre, textPlural: strings.LabelGenres, value: 'genres', sublist: true },
    { text: strings.LabelTag, textPlural: strings.LabelTags, value: 'tags', sublist: true },
    { text: strings.LabelSeries, textPlural: strings.LabelSeries, value: 'series', sublist: true },
    { text: strings.LabelAuthor, textPlural: strings.LabelAuthors, value: 'authors', sublist: true },
    { text: strings.LabelNarrator, textPlural: strings.LabelNarrators, value: 'narrators', sublist: true },
    { text: strings.LabelPublisher, textPlural: strings.LabelPublishers, value: 'publishers', sublist: true },
    { text: strings.LabelPublishedDecade, textPlural: strings.LabelPublishedDecades, value: 'publishedDecades', sublist: true },
    { text: strings.LabelLanguage, textPlural: strings.LabelLanguages, value: 'languages', sublist: true },
    { text: strings.LabelProgress, value: 'progress', sublist: true },
    { text: strings.LabelMissing, value: 'missing', sublist: true },
    { text: strings.LabelTracks, value: 'tracks', sublist: true },
    { text: strings.LabelEbooks, value: 'ebooks', sublist: true },
    { text: strings.LabelAbridged, value: 'abridged', sublist: false },
    { text: strings.ButtonIssues, value: 'issues', sublist: false },
    { text: strings.LabelRSSFeedOpen, value: 'feed-open', sublist: false }
  ]
  if (userCan(user, 'accessExplicitContent')) bookItems.push({ text: strings.LabelExplicit, value: 'explicit', sublist: false })
  if (isAdminOrUp(user)) bookItems.push({ text: strings.LabelShareOpen, value: 'share-open', sublist: false })
  const podcastItems: FilterItem[] = [
    { text: strings.LabelAll, value: 'all' },
    { text: strings.LabelGenre, textPlural: strings.LabelGenres, value: 'genres', sublist: true },
    { text: strings.LabelTag, textPlural: strings.LabelTags, value: 'tags', sublist: true },
    { text: strings.LabelLanguage, textPlural: strings.LabelLanguages, value: 'languages', sublist: true },
    { text: strings.ButtonIssues, value: 'issues', sublist: false },
    { text: strings.LabelRSSFeedOpen, value: 'feed-open', sublist: false }
  ]
  if (userCan(user, 'accessExplicitContent')) podcastItems.push({ text: strings.LabelExplicit, value: 'explicit', sublist: false })
  const selectItems = isSeries ? seriesItems : isPodcast ? podcastItems : bookItems

  const fixedLists: Record<string, Named[]> = {
    progress: [
      { id: 'finished', name: strings.LabelFinished },
      { id: 'in-progress', name: strings.LabelInProgress },
      { id: 'not-started', name: strings.LabelNotStarted },
      { id: 'not-finished', name: strings.LabelNotFinished }
    ],
    tracks: [
      { id: 'none', name: strings.LabelTracksNone },
      { id: 'single', name: strings.LabelTracksSingleTrack },
      { id: 'multi', name: strings.LabelTracksMultiTrack }
    ],
    ebooks: [
      { id: 'ebook', name: strings.LabelHasEbook },
      { id: 'no-ebook', name: strings.LabelMissingEbook },
      { id: 'supplementary', name: strings.LabelHasSupplementaryEbook },
      { id: 'no-supplementary', name: strings.LabelMissingSupplementaryEbook }
    ],
    missing: [
      { id: 'asin', name: 'ASIN' },
      { id: 'isbn', name: 'ISBN' },
      { id: 'authors', name: strings.LabelAuthor },
      { id: 'chapters', name: strings.LabelChapters },
      { id: 'cover', name: strings.LabelCover },
      { id: 'description', name: strings.LabelDescription },
      { id: 'genres', name: strings.LabelGenres },
      { id: 'language', name: strings.LabelLanguage },
      { id: 'narrators', name: strings.LabelNarrator },
      { id: 'publishedYear', name: strings.LabelPublishYear },
      { id: 'publisher', name: strings.LabelPublisher },
      { id: 'series', name: strings.LabelSeries },
      { id: 'subtitle', name: strings.LabelSubtitle },
      { id: 'tags', name: strings.LabelTags }
    ]
  }
  const listFor = (name: string): (string | Named)[] => fixedLists[name] ?? ((filterData as Record<string, (string | Named)[] | undefined>)[name] || [])

  let selectedText = ''
  if (value) {
    const parts = value.split('.')
    const filterName = selectItems.find((i) => i.value === parts[0])
    let filterValue: string | null = null
    if (parts.length > 1) {
      const decoded = decode(parts[1])
      if (parts[0] === 'series' && decoded === 'no-series') filterValue = strings.MessageNoSeries
      else if (['authors', 'series', ...Object.keys(fixedLists)].includes(parts[0])) filterValue = (listFor(parts[0]) as Named[]).find((x) => x.id == decoded)?.name ?? null
      else filterValue = decoded
    }
    if (filterName && filterValue) selectedText = `${filterName.text}: ${filterValue}`
    else if (filterName) selectedText = filterName.text
    else if (filterValue) selectedText = filterValue
  }

  const sublistItem = sublist ? selectItems.find((i) => i.value === sublist) : undefined
  const selectedSublistText = sublistItem?.textPlural || sublistItem?.text || ''
  const sublistItems = sublist ? listFor(sublist).map((item) => (typeof item === 'string' ? { text: item, value: encode(item) } : { text: item.name, value: encode(item.id) })) : []
  if (sublist === 'series') sublistItems.unshift({ text: strings.MessageNoSeries, value: encode('no-series') })

  const toggleMenu = () => {
    // Legacy `showMenu` watcher: opening shows the sublist of the current filter
    if (!showMenu) setSublist(selectedItemSublist)
    setShowMenu(!showMenu)
  }
  const clearSelected = () => {
    onChange('all')
    setShowMenu(false)
    onCommit?.('all')
  }
  const clickedOption = (option: { value: string; sublist?: boolean }) => {
    if (option.sublist) {
      setSublist(option.value)
      return
    }
    setShowMenu(false)
    if (value === option.value) return
    onChange(option.value)
    onCommit?.(option.value)
  }
  const check = (
    <div className="absolute inset-y-0 right-2 h-full flex items-center pointer-events-none">
      <span className="material-symbols text-base text-yellow-400">check</span>
    </div>
  )

  return (
    <div ref={wrapperRef} className={cn('relative', className)}>
      <div className="relative h-7">
        <button type="button" className="relative w-full h-full bg-bg border border-gray-500 hover:border-gray-400 rounded-sm shadow-xs pl-3 pr-3 py-0 text-left focus:outline-hidden sm:text-sm cursor-pointer" aria-haspopup="menu" aria-expanded={showMenu} onClick={(e) => (e.preventDefault(), toggleMenu())}>
          <span className="flex items-center justify-between">
            <span className={cn('block truncate text-xs', !selectedText && 'text-gray-300')}>{selectedText}</span>
          </span>
        </button>
        {value === 'all' ? (
          <span className="ml-3 absolute inset-y-0 right-0 flex items-center pr-2 pointer-events-none">
            <SelectorIcon />
          </span>
        ) : (
          <button aria-label={strings.ButtonClearFilter} className="ml-3 absolute inset-y-0 right-0 flex items-center pr-2 cursor-pointer text-gray-400 hover:text-gray-200" onMouseDown={(e) => e.stopPropagation()} onMouseUp={(e) => e.stopPropagation()} onClick={(e) => (e.stopPropagation(), e.preventDefault(), clearSelected())}>
            <span className="material-symbols" style={{ fontSize: '1.1rem' }}>
              close
            </span>
          </button>
        )}
      </div>

      <div style={{ maxHeight: 'calc(100vh - 125px)', ...(showMenu ? undefined : { display: 'none' }) }} className="absolute z-10 mt-1 w-full bg-bg border border-black-200 shadow-lg rounded-md py-1 ring-1 ring-black/5 overflow-auto focus:outline-hidden text-sm">
        <ul style={sublist ? { display: 'none' } : undefined} className="h-full w-full" role="menu">
          {selectItems.map((item) => (
            // Legacy bug kept: `aria-haspopup` is `menu` on the items without a sublist and `''` on those with one (Vue 2 keeps `''`; React's aria types do not list it)
            <li key={item.value} className={cn('select-none relative py-2 pr-9 cursor-pointer hover:bg-white/5', item.value === value ? 'bg-white/5 text-yellow-400' : 'text-gray-200 hover:text-white')} role="menuitem" aria-haspopup={item.sublist ? ('' as never) : 'menu'} onClick={() => clickedOption(item)}>
              <div className="flex items-center justify-between">
                <span className="font-normal ml-3 block truncate text-sm">{item.text}</span>
              </div>
              {item.sublist && (
                <div className="absolute right-1 top-0 bottom-0 h-full flex items-center">
                  <span className="material-symbols text-2xl" aria-label={strings.LabelMore}>
                    arrow_right
                  </span>
                </div>
              )}
              {item.value === value && check}
            </li>
          ))}
        </ul>
        <ul style={sublist ? undefined : { display: 'none' }} className="h-full w-full" role="menu">
          <li className="text-gray-50 select-none relative py-2 pl-9 cursor-pointer hover:bg-white/5" role="menuitem" onClick={() => setSublist(null)}>
            <div className="absolute left-1 top-0 bottom-0 h-full flex items-center">
              <span className="material-symbols text-2xl">arrow_left</span>
            </div>
            <div className="flex items-center justify-between">
              <span className="font-normal block truncate">{strings.ButtonBack}</span>
            </div>
          </li>
          {!sublistItems.length && (
            <li className="text-gray-400 select-none relative px-2" role="menuitem">
              <div className="flex items-center justify-center">
                <span className="font-normal block truncate py-2">{getString('LabelLibraryFilterSublistEmpty', [selectedSublistText])}</span>
              </div>
            </li>
          )}
          {sublistItems.map((item) => (
            <li key={item.value} className={cn('select-none relative px-2 cursor-pointer hover:bg-white/5', `${sublist}.${item.value}` === value ? 'bg-white/5 text-yellow-400' : 'text-gray-200 hover:text-white')} role="menuitem" onClick={() => clickedOption({ value: `${sublist}.${item.value}` })}>
              <div className="flex items-center">
                <span className="font-normal truncate py-2 text-xs">{item.text}</span>
              </div>
              {`${sublist}.${item.value}` === value && check}
            </li>
          ))}
        </ul>
      </div>
    </div>
  )
}
