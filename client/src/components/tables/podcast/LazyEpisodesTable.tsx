import { useVirtualizer, type Virtualizer } from '@tanstack/react-virtual'
import { useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type Ref } from 'react'
import type { MatchEpisodesResponse } from '@/api/types/item-page'
import type { LibraryItem, PodcastEpisode, PodcastLibraryItem } from '@/api/types/library-item'
import type { MediaProgress, User } from '@/api/types/user'
import { bus } from '@/lib/bus'
import { formatDate } from '@/lib/format'
import { api } from '@/lib/http'
import { supplant, useStrings } from '@/lib/i18n'
import { getMediaProgress, isAdminOrUp } from '@/lib/permissions'
import { toast } from '@/lib/toast'
import { usePlayerStore, type QueueItem } from '@/stores/player'
import { useSession } from '@/stores/session'
import { useUiStore } from '@/stores/ui'
import { FilterSelect } from '../../controls/FilterSelect'
import { SortSelect } from '../../controls/SortSelect'
import { RemoveEpisode } from '../../modals/podcast/RemoveEpisode'
import { Btn } from '../../ui/Btn'
import { ContextMenuDropdown, type ContextMenuItem } from '../../ui/ContextMenuDropdown'
import { LoadingIndicator } from '../../ui/LoadingIndicator'
import { ReadIconBtn } from '../../ui/ReadIconBtn'
import { TextInput } from '../../ui/TextInput'
import { Tooltip } from '../../ui/Tooltip'
import { LazyEpisodeRow } from './LazyEpisodeRow'

/** What the item page reads from the table (legacy `$refs.episodesTable.episodesList`). */
export interface LazyEpisodesTableHandle {
  episodesList: PodcastEpisode[]
}

/** Legacy h-44 row height; re-measured from the first row like legacy `recalcEpisodeRowHeight`. */
const defaultRowHeight = 44 * 4

const getNestedValue = (ob: unknown, s: string): unknown => s.split('.').reduce<unknown>((o, k) => (o as Record<string, unknown> | null | undefined)?.[k], ob)
const compare = (a: unknown, b: unknown) => String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: 'base' })

/** Legacy `episodesSorted`: filter by the user's progress, then sort (no pub date sorts as oldest; season then episode; then pub date). */
export function filterSortEpisodes(episodes: PodcastEpisode[], user: User | null, libraryItemId: string, filterKey: string, sortKey: string, sortDesc: boolean): PodcastEpisode[] {
  const progress = (ep: PodcastEpisode): MediaProgress | null => getMediaProgress(user, libraryItemId, ep.id)
  return episodes
    .filter((ep) => {
      if (filterKey === 'all') return true
      const episodeProgress = progress(ep)
      if (filterKey === 'incomplete') return !episodeProgress || !episodeProgress.isFinished
      if (filterKey === 'complete') return !!episodeProgress?.isFinished
      return !!episodeProgress && !episodeProgress.isFinished
    })
    .sort((x, y) => {
      const [a, b] = sortDesc ? [y, x] : [x, y]
      let aValue = sortKey.includes('.') ? getNestedValue(a, sortKey) : (a as unknown as Record<string, unknown>)[sortKey]
      let bValue = sortKey.includes('.') ? getNestedValue(b, sortKey) : (b as unknown as Record<string, unknown>)[sortKey]
      if (sortKey === 'publishedAt') {
        if (!aValue) aValue = Number.MAX_VALUE
        if (!bValue) bValue = Number.MAX_VALUE
      }
      const primaryCompare = compare(aValue, bValue)
      if (primaryCompare !== 0 || sortKey === 'publishedAt') return primaryCompare
      if (sortKey === 'season') {
        const secondaryCompare = compare(a.episode || '', b.episode || '')
        if (secondaryCompare !== 0) return secondaryCompare
      }
      return compare(a.publishedAt || Number.MAX_VALUE, b.publishedAt || Number.MAX_VALUE)
    })
}

/** Legacy used the window height, not the scroll container's, for the visible range. */
function observeWindowHeight(instance: Virtualizer<HTMLElement, Element>, cb: (rect: { width: number; height: number }) => void) {
  const update = () => cb({ width: instance.scrollElement?.clientWidth ?? 0, height: window.innerHeight })
  update()
  window.addEventListener('resize', update)
  return () => window.removeEventListener('resize', update)
}

export interface LazyEpisodesTableProps {
  libraryItem: PodcastLibraryItem
  ref?: Ref<LazyEpisodesTableHandle>
}

/**
 * Legacy `tables/podcast/LazyEpisodesTable.vue`: filter, sort, search and batch-select a podcast's episodes. Rows are
 * virtualised with TanStack Virtual against the item page's scroll container (`#item-page-wrapper`).
 */
export function LazyEpisodesTable({ libraryItem, ref }: LazyEpisodesTableProps) {
  const strings = useStrings()
  const user = useSession((s) => s.user)
  const dateFormat = useSession((s) => s.serverSettings?.dateFormat)
  const userIsAdminOrUp = isAdminOrUp(user)
  const [filterKey, setFilterKey] = useState(() => localStorage.getItem('podcastEpisodesFilter') || 'incomplete')
  const [sortBy] = useState(() => localStorage.getItem('podcastEpisodesSortBy') || 'publishedAt-desc')
  const [sortKey, setSortKey] = useState(() => sortBy.split('-')[0])
  const [sortDesc, setSortDesc] = useState(() => sortBy.split('-')[1] === 'desc')
  const [selectedEpisodes, setSelectedEpisodes] = useState<PodcastEpisode[]>([])
  const [showPodcastRemoveModal, setShowPodcastRemoveModal] = useState(false)
  const [episodesToRemove, setEpisodesToRemove] = useState<PodcastEpisode[]>([])
  const [processing, setProcessing] = useState(false)
  const [search, setSearch] = useState('')
  const [searchText, setSearchText] = useState('')
  const [isSearching, setIsSearching] = useState(false)
  const [rowHeight, setRowHeight] = useState(defaultRowHeight)
  const [scrollMargin, setScrollMargin] = useState(0)
  const searchTimeout = useRef<ReturnType<typeof setTimeout>>(undefined)
  const listRef = useRef<HTMLDivElement>(null)

  const libraryItemId = libraryItem.id
  const media = libraryItem.media
  const mediaMetadata = media.metadata
  const episodes = media.episodes || []
  const episodesSorted = filterSortEpisodes(episodes, user, libraryItemId, filterKey, sortKey, sortDesc)
  const episodesList = episodesSorted.filter((episode) => !searchText || episode.title?.toLowerCase().includes(searchText) || episode.subtitle?.toLowerCase().includes(searchText))
  const totalEpisodes = episodesList.length
  const isSelectionMode = selectedEpisodes.length > 0
  const isFinished = (episode: PodcastEpisode) => !!getMediaProgress(user, libraryItemId, episode.id)?.isFinished
  const selectedIsFinished = !selectedEpisodes.some((episode) => !isFinished(episode))
  const allEpisodesFinished = !episodesSorted.some((episode) => !isFinished(episode))

  useImperativeHandle(ref, () => ({ episodesList }), [episodesList])
  useEffect(() => () => clearTimeout(searchTimeout.current), [])

  const getScrollElement = () => document.getElementById('item-page-wrapper')
  const virtualizer = useVirtualizer<HTMLElement, Element>({ count: totalEpisodes, getScrollElement, estimateSize: () => rowHeight, overscan: 2, scrollMargin, observeElementRect: observeWindowHeight })

  // The list's offset inside the scroll container (content above it can grow: description, expanded tables).
  useLayoutEffect(() => {
    const measure = () => {
      const scrollEl = getScrollElement()
      const list = listRef.current
      if (!scrollEl || !list) return
      setScrollMargin(list.getBoundingClientRect().top - scrollEl.getBoundingClientRect().top + scrollEl.scrollTop)
      const first = list.querySelector<HTMLElement>('[data-episode-row]')
      if (first) setRowHeight(parseInt(getComputedStyle(first).height) || defaultRowHeight)
    }
    measure()
    const scrollEl = getScrollElement()
    scrollEl?.addEventListener('scroll', measure, { passive: true })
    return () => scrollEl?.removeEventListener('scroll', measure)
  }, [totalEpisodes])

  useEffect(() => virtualizer.measure(), [rowHeight, virtualizer])

  // Legacy `filterSortChanged` on the selects' change event: only user changes are saved, not the initial values.
  const savedFilterSort = useRef(`${filterKey}|${sortKey}|${sortDesc}`)
  useEffect(() => {
    const current = `${filterKey}|${sortKey}|${sortDesc}`
    if (current === savedFilterSort.current) return
    savedFilterSort.current = current
    localStorage.setItem('podcastEpisodesFilter', filterKey)
    localStorage.setItem('podcastEpisodesSortBy', sortKey + (sortDesc ? '-desc' : ''))
  }, [filterKey, sortKey, sortDesc])

  const queueItemFor = (episode: PodcastEpisode): QueueItem => ({
    libraryItemId,
    libraryId: libraryItem.libraryId,
    episodeId: episode.id,
    title: episode.title,
    subtitle: mediaMetadata.title ?? '',
    caption: episode.publishedAt ? supplant(strings.LabelPublishedDate, [formatDate(episode.publishedAt, dateFormat)]) : strings.LabelUnknownPublishDate,
    duration: episode.audioFile?.duration || null,
    coverPath: media.coverPath || null
  })

  const inputUpdate = (value: string) => {
    setSearch(value)
    clearTimeout(searchTimeout.current)
    setIsSearching(true)
    searchTimeout.current = setTimeout(() => {
      setIsSearching(false)
      setSearchText(value.trim() ? value.toLowerCase().trim() : '')
    }, 750)
  }

  const clearSelected = () => setSelectedEpisodes([])

  const batchUpdateEpisodesFinished = (eps: PodcastEpisode[], newIsFinished: boolean) => {
    if (!eps.length) return
    setProcessing(true)
    const payloads = eps.map((episode) => ({ libraryItemId, episodeId: episode.id, isFinished: newIsFinished }))
    api
      .patch('/api/me/progress/batch/update', payloads)
      .then(() => {
        toast.success(strings.ToastBatchUpdateSuccess)
        setProcessing(false)
        clearSelected()
      })
      .catch((error: unknown) => {
        toast.error(strings.ToastBatchUpdateFailed)
        console.error('Failed to batch update read/not read', error)
        setProcessing(false)
      })
  }

  const markAllEpisodesFinished = () => {
    const newIsFinished = !allEpisodesFinished
    useUiStore.getState().showConfirm({
      message: newIsFinished ? strings.MessageConfirmMarkAllEpisodesFinished : strings.MessageConfirmMarkAllEpisodesNotFinished,
      callback: (confirmed) => {
        if (confirmed) batchUpdateEpisodesFinished(episodes, newIsFinished)
      },
      type: 'yesNo'
    })
  }

  const quickMatchAllEpisodes = () => {
    if (!mediaMetadata.feedUrl) {
      toast.error(strings.MessagePodcastHasNoRSSFeedForMatching)
      return
    }
    setProcessing(true)
    useUiStore.getState().showConfirm({
      message: strings.MessageConfirmQuickMatchEpisodes,
      callback: (confirmed) => {
        if (confirmed) {
          api
            .post<MatchEpisodesResponse>(`/api/podcasts/${libraryItemId}/match-episodes`, undefined, { query: { override: 1 } })
            .then((data) => {
              if (data.numEpisodesUpdated) toast.success(supplant(strings.ToastEpisodeUpdateSuccess, [data.numEpisodesUpdated]))
              else toast.info(strings.ToastNoUpdatesNecessary)
            })
            .catch((error: unknown) => {
              console.error('Failed to request match episodes', error)
              toast.error(strings.ToastFailedToMatch)
            })
        }
        setProcessing(false)
      },
      type: 'yesNo'
    })
  }

  const contextMenuItems: ContextMenuItem[] = []
  if (userIsAdminOrUp) contextMenuItems.push({ text: strings.MessageQuickMatchAllEpisodes, action: 'quick-match-episodes' })
  contextMenuItems.push({ text: allEpisodesFinished ? strings.MessageMarkAllEpisodesNotFinished : strings.MessageMarkAllEpisodesFinished, action: 'batch-mark-as-finished' })
  const contextMenuAction = ({ action }: { action: string }) => {
    if (processing) return
    if (action === 'quick-match-episodes') quickMatchAllEpisodes()
    else if (action === 'batch-mark-as-finished') markAllEpisodesFinished()
  }

  const episodeSelected = ({ isSelected, episode }: { isSelected: boolean; episode: PodcastEpisode }) => setSelectedEpisodes((prev) => (isSelected ? [...prev, episode] : prev.filter((ep) => ep.id !== episode.id)))

  const playEpisode = (episode: PodcastEpisode) => {
    const episodeIndex = episodesList.findIndex((e) => e.id === episode.id)
    const queueItems = episodesList
      .slice(episodeIndex)
      .filter((ep) => !isFinished(ep) || ep.id === episode.id)
      .map(queueItemFor)
    bus.emit('play-item', { libraryItemId, episodeId: episode.id, queueItems })
  }

  const removeEpisode = (eps: PodcastEpisode[]) => {
    setEpisodesToRemove(eps)
    setShowPodcastRemoveModal(true)
  }

  const editEpisode = (episode: PodcastEpisode) => {
    const ui = useUiStore.getState()
    ui.setEpisodeTableEpisodeIds(episodesSorted.map((e) => e.id))
    ui.openGlobalModal({ kind: 'editEpisode', libraryItem: libraryItem as LibraryItem, episode })
  }

  return (
    <div id="lazy-episodes-table" className="w-full py-6">
      <div className="flex flex-wrap flex-col md:flex-row md:items-center mb-4">
        <div className="flex items-center flex-nowrap whitespace-nowrap mb-2 md:mb-0">
          <p className="text-lg mb-0 font-semibold">{strings.HeaderEpisodes}</p>
          <div className="inline-flex bg-white/5 px-1 mx-2 rounded-md text-sm text-gray-100">
            {episodesList.length === episodes.length ? (
              <p>{episodes.length}</p>
            ) : (
              <p>
                {episodesList.length} / {episodes.length}
              </p>
            )}
          </div>
        </div>
        <div className="grow hidden md:block" />
        <div className="flex items-center">
          {isSelectionMode ? (
            <>
              <Tooltip html text={selectedIsFinished ? strings.MessageMarkAsNotFinished : strings.MessageMarkAsFinished} direction="bottom">
                <ReadIconBtn disabled={processing} isRead={selectedIsFinished} onClick={() => batchUpdateEpisodesFinished(selectedEpisodes, !selectedIsFinished)} className="mx-1.5" />
              </Tooltip>
              <Btn color="bg-error" disabled={processing} small className="h-9" onClick={() => removeEpisode(selectedEpisodes)}>
                {supplant(strings.MessageRemoveEpisodes, [selectedEpisodes.length])}
              </Btn>
              <Btn disabled={processing} small className="ml-2 h-9" onClick={clearSelected}>
                {strings.ButtonCancel}
              </Btn>
            </>
          ) : (
            <>
              <FilterSelect
                value={filterKey}
                onChange={setFilterKey}
                items={[
                  { value: 'all', text: strings.LabelShowAll },
                  { value: 'incomplete', text: strings.LabelIncomplete },
                  { value: 'complete', text: strings.LabelComplete },
                  { value: 'in_progress', text: strings.LabelInProgress }
                ]}
                className="w-36 h-9 md:ml-4"
              />
              <SortSelect
                value={sortKey}
                onChange={setSortKey}
                descending={sortDesc}
                onDescendingChange={setSortDesc}
                items={[
                  { text: strings.LabelPubDate, value: 'publishedAt' },
                  { text: strings.LabelTitle, value: 'title' },
                  { text: strings.LabelSeason, value: 'season' },
                  { text: strings.LabelEpisode, value: 'episode' },
                  { text: strings.LabelFilename, value: 'audioFile.metadata.filename' }
                ]}
                className="w-44 md:w-48 h-9 ml-1 sm:ml-4"
              />
              <div className="grow md:hidden" />
              {contextMenuItems.length > 0 && <ContextMenuDropdown items={contextMenuItems} className="ml-1" onAction={contextMenuAction} />}
            </>
          )}
        </div>
      </div>
      {episodes.length > 0 && (
        <div className="w-full py-3 mx-auto flex">
          <form onSubmit={(e) => e.preventDefault()} className="flex grow">
            <TextInput value={search} onChange={inputUpdate} type="search" placeholder={strings.PlaceholderSearchEpisode} className="grow mr-2 text-sm md:text-base" />
          </form>
        </div>
      )}
      <div ref={listRef} className="relative min-h-44" style={{ height: totalEpisodes ? virtualizer.getTotalSize() : undefined }}>
        {virtualizer.getVirtualItems().map((row) => {
          const episode = episodesList[row.index]
          return (
            <div key={episode.id} data-episode-row id={`episode-${row.index}`} className="w-full h-44 px-2 py-3 overflow-hidden border-b border-white/10 absolute left-0" style={{ top: row.start - scrollMargin }}>
              <LazyEpisodeRow
                index={row.index}
                libraryItemId={libraryItemId}
                episode={episode}
                sortKey={sortKey}
                isSelectionMode={isSelectionMode}
                isSelected={selectedEpisodes.some((ep) => ep.id === episode.id)}
                onSelected={episodeSelected}
                onView={(ep) => useUiStore.getState().openGlobalModal({ kind: 'viewEpisode', libraryItem: libraryItem as LibraryItem, episode: ep })}
                onPlay={playEpisode}
                onAddToQueue={(ep) => usePlayerStore.getState().addItemToQueue(queueItemFor(ep))}
                onRemove={(ep) => removeEpisode([ep])}
                onEdit={editEpisode}
                onAddToPlaylist={(ep) => useUiStore.getState().openGlobalModal({ kind: 'playlists', items: [{ libraryItem: libraryItem as LibraryItem, episode: ep }] })}
              />
            </div>
          )
        })}
        {isSearching ? (
          <div className={`w-full h-full absolute inset-0 flex justify-center py-12 ${totalEpisodes ? 'bg-black/50' : ''}`}>
            <LoadingIndicator />
          </div>
        ) : (
          !totalEpisodes && (
            <div id="no-episodes" className="h-44 flex items-center justify-center">
              <p className="text-lg">{strings.MessageNoEpisodes}</p>
            </div>
          )
        )}
      </div>

      <RemoveEpisode
        open={showPodcastRemoveModal}
        onOpenChange={(open) => {
          setShowPodcastRemoveModal(open)
          if (!open) setEpisodesToRemove([])
        }}
        libraryItem={libraryItem as LibraryItem}
        episodes={episodesToRemove}
        onClearSelected={clearSelected}
      />
    </div>
  )
}
