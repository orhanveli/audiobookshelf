import { Link } from '@tanstack/react-router'
import { useEffect, useRef, useState } from 'react'
import { authorMatchPayload, setAuthorMatching, setSeries, useBookshelfTotal } from '@/api/bookshelf'
import { ensureLibrary, useCurrentLibrary, useLibrary } from '@/api/libraries'
import type { SeriesWithProgress } from '@/api/types/bookshelf'
import type { Author, Series } from '@/api/types/misc'
import { cn } from '@/lib/cn'
import { downloadFile } from '@/lib/download'
import { apiUrl, api } from '@/lib/http'
import { formatNumber, getString, useStrings } from '@/lib/i18n'
import { isAdminOrUp, isSeriesRemovedFromContinueListening, userCan } from '@/lib/permissions'
import { useRouteName } from '@/lib/route-name'
import { useSocketEvent } from '@/lib/socket'
import { toast } from '@/lib/toast'
import { useLibraryStore } from '@/stores/library'
import { useSession } from '@/stores/session'
import { useUiStore } from '@/stores/ui'
import { updateUserSettings, useUserSettings, type UserSettings } from '@/stores/user-settings'
import { useNavigate, useRouterState } from '@tanstack/react-router'
import { LibraryFilterSelect } from '../controls/LibraryFilterSelect'
import { LibrarySortSelect } from '../controls/LibrarySortSelect'
import { SortSelect } from '../controls/SortSelect'
import { Btn } from '../ui/Btn'
import { ContextMenuDropdown, type ContextMenuItem } from '../ui/ContextMenuDropdown'
import { IconBtn } from '../ui/IconBtn'
import { Tooltip } from '../ui/Tooltip'

export interface BookShelfToolbarProps {
  /**
   * Legacy call sites: the bookshelf passes its `id || ''` (`''`, `series`, `collections`, `playlists`, `authors`); the other
   * pages pass `narrators`, `search`, `library-stats`, `podcast-search` or `recent-episodes`; the series page and the
   * library home pass none.
   */
  page?: string
  isHome?: boolean
  /** The series page's series (with the `progress` and `rssFeed` it was fetched with). */
  selectedSeries?: (Series & Partial<Pick<SeriesWithProgress, 'progress' | 'rssFeed'>>) | null
  searchQuery?: string
}

/** Legacy `components/app/BookShelfToolbar.vue`. */
export function BookShelfToolbar({ page, isHome = false, selectedSeries = null, searchQuery }: BookShelfToolbarProps) {
  const strings = useStrings()
  const navigate = useNavigate()
  const routeName = useRouteName()
  const routeFilter = useRouterState({ select: (s) => (s.location.search as Record<string, string | undefined>).filter })
  const user = useSession((s) => s.user)
  const currentLibraryId = useLibraryStore((s) => s.currentLibraryId) ?? ''
  const currentLibrary = useCurrentLibrary()
  const numUserPlaylists = useLibrary(currentLibraryId).data?.numUserPlaylists ?? 0
  const storeSettings = useUserSettings((s) => s.settings)
  const isBatchSelecting = useUiStore((s) => s.selectedMediaItems.length > 0)
  const numShowing = useBookshelfTotal((s) => s.total)
  const [processingSeries, setProcessingSeries] = useState(false)
  const [processingIssues, setProcessingIssues] = useState(false)
  const [processingAuthors, setProcessingAuthors] = useState(false)

  // Legacy keeps its own copy of the settings: the selects edit it and `saveSettings` sends all of it
  const [settings, setSettingsState] = useState<UserSettings>(storeSettings)
  const settingsRef = useRef(settings)
  const setSettings = (patch: Partial<UserSettings>) => {
    settingsRef.current = { ...settingsRef.current, ...patch }
    setSettingsState(settingsRef.current)
  }
  // Legacy `user-settings` listener: store changes flow into the copy
  useEffect(() => {
    settingsRef.current = { ...settingsRef.current, ...storeSettings }
    setSettingsState(settingsRef.current)
  }, [storeSettings])
  const saveSettings = () => updateUserSettings(settingsRef.current)

  // Legacy started at 0 until the bookshelf reported its total
  useEffect(() => useBookshelfTotal.setState({ total: 0 }), [])

  const userIsAdminOrUp = isAdminOrUp(user)
  const userCanDelete = userCan(user, 'delete')
  const userCanUpdate = userCan(user, 'update')
  const userCanDownload = userCan(user, 'download')
  const libraryProvider = currentLibrary?.provider || 'google'
  const isBookLibrary = currentLibrary?.mediaType === 'book'
  const isPodcastLibrary = currentLibrary?.mediaType === 'podcast'
  const isLibraryPage = page === ''
  const isSeriesPage = page === 'series'
  const isCollectionsPage = page === 'collections'
  const isPlaylistsPage = page === 'playlists'
  const isAuthorsPage = page === 'authors'
  const isHomePage = routeName === 'library-library'
  const isPodcastSearchPage = routeName === 'library-library-podcast-search'
  const isPodcastLatestPage = routeName === 'library-library-podcast-latest'
  const isPodcastDownloadQueuePage = routeName === 'library-library-podcast-download-queue'
  let entityName = ''
  if (isPodcastLibrary) entityName = strings.LabelPodcasts
  else if (!page) entityName = strings.LabelBooks
  else if (isSeriesPage) entityName = strings.LabelSeries
  else if (isCollectionsPage) entityName = strings.LabelCollections
  else if (isPlaylistsPage) entityName = strings.LabelPlaylists
  else if (isAuthorsPage) entityName = strings.LabelAuthors
  const seriesId = selectedSeries ? selectedSeries.id : null
  const seriesProgress = selectedSeries?.progress ?? null
  const seriesRssFeed = selectedSeries?.rssFeed ?? null
  const seriesLibraryItemIds = seriesProgress?.libraryItemIds || []
  const isSeriesFinished = !!seriesProgress && !!seriesProgress.isFinished
  const seriesRemovedFromContinueListening = seriesId ? isSeriesRemovedFromContinueListening(user, seriesId) : false
  const isIssuesFilter = storeSettings.filterBy === 'issues' && routeFilter === 'issues'
  const showPlaylists = numUserPlaylists > 0

  const addSubtitlesMenuItem = (items: ContextMenuItem[]) => {
    if (isBookLibrary && (!page || page === 'search')) items.push(settings.showSubtitles ? { text: strings.LabelHideSubtitles, action: 'hide-subtitles' } : { text: strings.LabelShowSubtitles, action: 'show-subtitles' })
  }
  const contextMenuItems: ContextMenuItem[] = []
  if (isPodcastLibrary && isLibraryPage && userCanDownload) contextMenuItems.push({ text: strings.LabelExportOPML, action: 'export-opml' })
  addSubtitlesMenuItem(contextMenuItems)
  if (isLibraryPage && isBookLibrary && !isBatchSelecting) contextMenuItems.push(settings.collapseSeries ? { text: strings.LabelExpandSeries, action: 'expand-series' } : { text: strings.LabelCollapseSeries, action: 'collapse-series' })

  const seriesContextMenuItems: ContextMenuItem[] = []
  if (selectedSeries) {
    seriesContextMenuItems.push({ text: isSeriesFinished ? strings.MessageMarkAsNotFinished : strings.MessageMarkAsFinished, action: 'mark-series-finished' })
    if (userIsAdminOrUp || selectedSeries.rssFeed) seriesContextMenuItems.push({ text: strings.LabelOpenRSSFeed, action: 'open-rss-feed' })
    if (seriesRemovedFromContinueListening) seriesContextMenuItems.push({ text: strings.LabelReAddSeriesToContinueListening, action: 're-add-to-continue-listening' })
    addSubtitlesMenuItem(seriesContextMenuItems)
    if (isBookLibrary && !isBatchSelecting) seriesContextMenuItems.push(settings.collapseBookSeries ? { text: strings.LabelExpandSubSeries, action: 'expand-sub-series' } : { text: strings.LabelCollapseSubSeries, action: 'collapse-sub-series' })
  }

  const seriesSortItems = [
    { text: strings.LabelName, value: 'name' },
    { text: strings.LabelNumberOfBooks, value: 'numBooks' },
    { text: strings.LabelAddedAt, value: 'addedAt' },
    { text: strings.LabelLastBookAdded, value: 'lastBookAdded' },
    { text: strings.LabelLastBookUpdated, value: 'lastBookUpdated' },
    { text: strings.LabelTotalDuration, value: 'totalDuration' },
    { text: strings.LabelRandomly, value: 'random' }
  ]
  const authorSortItems = [
    { text: strings.LabelAuthorFirstLast, value: 'name' },
    { text: strings.LabelAuthorLastFirst, value: 'lastFirst' },
    { text: strings.LabelNumberOfBooks, value: 'numBooks' },
    { text: strings.LabelAddedAt, value: 'addedAt' },
    { text: strings.LabelUpdatedAt, value: 'updatedAt' }
  ]

  /** Subtitles, collapse series and collapse sub-series toggles; true when `action` was one of them. */
  const handleToggleAction = (action: string) => {
    const toggles: Record<string, Partial<UserSettings>> = {
      'show-subtitles': { showSubtitles: true },
      'hide-subtitles': { showSubtitles: false },
      'collapse-series': { collapseSeries: true },
      'expand-series': { collapseSeries: false },
      'collapse-sub-series': { collapseBookSeries: true },
      'expand-sub-series': { collapseBookSeries: false }
    }
    if (!toggles[action]) return false
    setSettings(toggles[action])
    saveSettings()
    return true
  }

  const contextMenuAction = ({ action }: { action: string }) => {
    // Legacy-compat credential in the URL: a plain download link cannot send the bearer header
    if (action === 'export-opml') return downloadFile(apiUrl(`/api/libraries/${currentLibraryId}/opml?token=${useSession.getState().accessToken}`), null, true)
    if (action === 'collapse-sub-series' || action === 'expand-sub-series') return
    handleToggleAction(action)
  }

  const showOpenSeriesRSSFeed = () => {
    if (!selectedSeries) return
    useUiStore.getState().openGlobalModal({ kind: 'rssFeed', entity: { id: selectedSeries.id, name: selectedSeries.name, type: 'series', feed: selectedSeries.rssFeed } })
  }

  const reAddSeriesToContinueListening = () => {
    setProcessingSeries(true)
    api
      .get(`/api/me/series/${seriesId}/readd-to-continue-listening`)
      .then(() => toast.success(strings.ToastItemUpdateSuccess))
      .catch((error: unknown) => {
        console.error('Failed to re-add series to continue listening', error)
        toast.error(strings.ToastFailedToUpdate)
      })
      .finally(() => setProcessingSeries(false))
  }

  const markSeriesFinished = () => {
    const newIsFinished = !isSeriesFinished
    useUiStore.getState().showConfirm({
      message: newIsFinished ? strings.MessageConfirmMarkSeriesFinished : strings.MessageConfirmMarkSeriesNotFinished,
      callback: (confirmed) => {
        if (!confirmed) return
        setProcessingSeries(true)
        const updateProgressPayloads = seriesLibraryItemIds.map((lid) => ({ libraryItemId: lid, isFinished: newIsFinished }))
        api
          .patch('/api/me/progress/batch/update', updateProgressPayloads)
          .then(() => {
            toast.success(strings.ToastSeriesUpdateSuccess)
            if (seriesId) setSeries(currentLibraryId, seriesId, (s) => ({ ...s, progress: s.progress ? { ...s.progress, isFinished: newIsFinished } : s.progress }))
          })
          .catch((error: unknown) => {
            toast.error(strings.ToastSeriesUpdateFailed)
            console.error('Failed to batch update read/not read', error)
          })
          .finally(() => setProcessingSeries(false))
      },
      type: 'yesNo'
    })
  }

  const seriesContextMenuAction = ({ action }: { action: string }) => {
    if (action === 'open-rss-feed') return showOpenSeriesRSSFeed()
    if (action === 're-add-to-continue-listening' || action === 'mark-series-finished') {
      if (processingSeries) return console.warn('Already processing series')
      return action === 'mark-series-finished' ? markSeriesFinished() : reAddSeriesToContinueListening()
    }
    handleToggleAction(action)
  }

  const matchAllAuthors = async () => {
    setProcessingAuthors(true)
    try {
      // All authors, in the order they are shown
      const { authors } = await api.get<{ authors: Author[] }>(`/api/libraries/${currentLibraryId}/authors?sort=${settingsRef.current.authorSortBy}&desc=${settingsRef.current.authorSortDesc}`)
      for (const author of authors) {
        setAuthorMatching(author.id, true)
        const response = await api.post<{ updated: boolean; author: Author }>(`/api/authors/${author.id}/match`, authorMatchPayload(author, libraryProvider)).catch((error: unknown) => {
          console.error('Failed', error)
          return null
        })
        if (!response) {
          console.error(`Author ${author.name} not found`)
          toast.error(getString('ToastAuthorNotFound', [author.name]))
        } else if (response.updated) {
          console.log(`Author ${response.author.name} was updated${response.author.imagePath ? '' : ' (no image found)'}`)
        } else {
          console.log(`No updates were made for Author ${response.author.name}`)
        }
        setAuthorMatching(author.id, false)
      }
    } catch (error) {
      console.error('Failed to match all authors', error)
      toast.error(strings.ToastMatchAllAuthorsFailed)
    }
    setProcessingAuthors(false)
  }

  const removeAllIssues = () => {
    // Legacy used the browser's confirm here
    if (!window.confirm(`Are you sure you want to remove all library items with issues?\n\nNote: This will not delete any files`)) return
    setProcessingIssues(true)
    api
      .delete(`/api/libraries/${currentLibraryId}/issues`)
      .then(() => {
        toast.success(strings.ToastRemoveItemsWithIssuesSuccess)
        void navigate({ to: `/library/${currentLibraryId}/bookshelf` })
        void ensureLibrary(currentLibraryId)
      })
      .catch((error: unknown) => {
        console.error('Failed to remove library items with issues', error)
        toast.error(strings.ToastRemoveItemsWithIssuesFailed)
      })
      .finally(() => setProcessingIssues(false))
  }

  useSocketEvent('rss_feed_open', (data) => {
    if (seriesId && data.entityId === seriesId) setSeries(currentLibraryId, seriesId, (s) => ({ ...s, rssFeed: data }))
  })
  useSocketEvent('rss_feed_closed', (data) => {
    if (seriesId && data.entityId === seriesId) setSeries(currentLibraryId, seriesId, (s) => ({ ...s, rssFeed: null }))
  })

  const tab = (active: boolean) => cn('grow h-full flex justify-center items-center', active ? 'bg-primary/80' : 'bg-primary/40')
  const base = `/library/${currentLibraryId}`
  const selectClass = 'w-36 sm:w-44 md:w-48 h-7.5 ml-1 sm:ml-4'

  return (
    <div className="w-full h-20 md:h-10 relative">
      <div className="flex md:hidden h-10 items-center">
        <Link to={base as never} className={tab(isHomePage)}>
          {isHomePage || isPodcastLibrary ? <p className="text-sm">{strings.ButtonHome}</p> : <span className="material-symbols text-lg">home</span>}
        </Link>
        <Link to={`${base}/bookshelf` as never} className={tab(isLibraryPage)}>
          {isLibraryPage || isPodcastLibrary ? <p className="text-sm">{strings.ButtonLibrary}</p> : <span className="material-symbols text-lg">import_contacts</span>}
        </Link>
        {isPodcastLibrary && (
          <Link to={`${base}/podcast/latest` as never} className={tab(isPodcastLatestPage)}>
            <p className="text-sm">{strings.ButtonLatest}</p>
          </Link>
        )}
        {isBookLibrary && (
          <Link to={`${base}/bookshelf/series` as never} className={tab(isSeriesPage)}>
            {isSeriesPage ? <p className="text-sm">{strings.ButtonSeries}</p> : <span className="material-symbols text-lg">view_column</span>}
          </Link>
        )}
        {showPlaylists && (
          <Link to={`${base}/bookshelf/playlists` as never} className={tab(isPlaylistsPage)}>
            {isPlaylistsPage || isPodcastLibrary ? <p className="text-sm">{strings.ButtonPlaylists}</p> : <span className="material-symbols text-lg">&#xe03d;</span>}
          </Link>
        )}
        {isBookLibrary && (
          <Link to={`${base}/bookshelf/collections` as never} className={tab(isCollectionsPage)}>
            {isCollectionsPage ? <p className="text-sm">{strings.ButtonCollections}</p> : <span className="material-symbols text-lg">&#xe431;</span>}
          </Link>
        )}
        {isBookLibrary && (
          <Link to={`${base}/bookshelf/authors` as never} className={tab(isAuthorsPage)}>
            {isAuthorsPage ? <p className="text-sm">{strings.ButtonAuthors}</p> : <span className="material-symbols text-lg">groups</span>}
          </Link>
        )}
        {isPodcastLibrary && userIsAdminOrUp && (
          <Link to={`${base}/podcast/search` as never} className={tab(isPodcastSearchPage)}>
            <p className="text-sm">{strings.ButtonAdd}</p>
          </Link>
        )}
        {isPodcastLibrary && userIsAdminOrUp && (
          <Link to={`${base}/podcast/download-queue` as never} className={tab(isPodcastDownloadQueuePage)}>
            <p className="text-sm">{strings.ButtonDownloadQueue}</p>
          </Link>
        )}
      </div>
      <div id="toolbar" role="toolbar" aria-label="Library Toolbar" className="absolute top-10 md:top-0 left-0 w-full h-10 md:h-full z-40 flex items-center justify-end md:justify-start px-2 md:px-8" style={{ boxShadow: '0px 8px 6px #111111aa' }}>
        {selectedSeries ? (
          // Series books page
          <>
            <p className="pl-2 text-base md:text-lg">{selectedSeries.name}</p>
            <div className="w-6 h-6 rounded-full bg-black/30 flex items-center justify-center ml-3">
              <span className="font-mono">{formatNumber(numShowing)}</span>
            </div>
            <div className="grow" />
            {seriesRssFeed && (
              <Tooltip html text={strings.LabelOpenRSSFeed} direction="top">
                <IconBtn icon="rss_feed" className="mx-0.5" size={7} iconFontSize="1.2rem" bgColor="bg-success" outlined onClick={showOpenSeriesRSSFeed} />
              </Tooltip>
            )}
            {!isBatchSelecting && seriesContextMenuItems.length > 0 && <ContextMenuDropdown items={seriesContextMenuItems} className="mx-px" onAction={seriesContextMenuAction} />}
          </>
        ) : page !== 'search' && page !== 'podcast-search' && page !== 'recent-episodes' && !isHome && !isAuthorsPage ? (
          // Library & collections page
          <>
            <p className="hidden md:block">
              {formatNumber(numShowing)} {entityName}
            </p>
            <div className="grow hidden sm:inline-block" />
            {isLibraryPage && !isBatchSelecting && <LibraryFilterSelect value={settings.filterBy} onChange={(filterBy) => setSettings({ filterBy })} onCommit={saveSettings} className={selectClass} />}
            {isLibraryPage && !isBatchSelecting && <LibrarySortSelect value={settings.orderBy} onChange={(orderBy) => setSettings({ orderBy })} descending={settings.orderDesc} onDescendingChange={(orderDesc) => setSettings({ orderDesc })} onCommit={saveSettings} className={selectClass} />}
            {isSeriesPage && !isBatchSelecting && <LibraryFilterSelect value={settings.seriesFilterBy} onChange={(seriesFilterBy) => setSettings({ seriesFilterBy })} onCommit={saveSettings} isSeries className={selectClass} />}
            {isSeriesPage && !isBatchSelecting && <SortSelect value={settings.seriesSortBy} onChange={(seriesSortBy) => setSettings({ seriesSortBy })} descending={settings.seriesSortDesc} onDescendingChange={(seriesSortDesc) => setSettings({ seriesSortDesc })} items={seriesSortItems} onCommit={saveSettings} className={selectClass} />}
            {isIssuesFilter && userCanDelete && !isBatchSelecting && (
              <Btn loading={processingIssues} color="bg-error" small className="ml-4" onClick={removeAllIssues}>
                {strings.ButtonRemoveAll} {formatNumber(numShowing)} {entityName}
              </Btn>
            )}
            {contextMenuItems.length > 0 && <ContextMenuDropdown items={contextMenuItems} menuWidth={110} className="ml-2" onAction={contextMenuAction} />}
          </>
        ) : page === 'search' ? (
          <>
            <div className="grow" />
            <p>
              {strings.MessageSearchResultsFor} "{searchQuery}"
            </p>
            <div className="grow" />
            {contextMenuItems.length > 0 && <ContextMenuDropdown items={contextMenuItems} menuWidth={110} className="ml-2" onAction={contextMenuAction} />}
          </>
        ) : isAuthorsPage ? (
          <>
            <p className="hidden md:block">
              {formatNumber(numShowing)} {entityName}
            </p>
            <div className="grow hidden sm:inline-block" />
            {userCanUpdate && !isBatchSelecting && (
              <Btn loading={processingAuthors} color="bg-primary" small onClick={() => void matchAllAuthors()}>
                {strings.ButtonMatchAllAuthors}
              </Btn>
            )}
            <SortSelect value={settings.authorSortBy} onChange={(authorSortBy) => setSettings({ authorSortBy })} descending={settings.authorSortDesc} onDescendingChange={(authorSortDesc) => setSettings({ authorSortDesc })} items={authorSortItems} onCommit={saveSettings} className={selectClass} />
          </>
        ) : isHome ? (
          <>
            <div className="grow" />
            {contextMenuItems.length > 0 && <ContextMenuDropdown items={contextMenuItems} menuWidth={110} className="ml-2" onAction={contextMenuAction} />}
          </>
        ) : null}
      </div>
    </div>
  )
}
