import { useNavigate } from '@tanstack/react-router'
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type MouseEvent } from 'react'
import { useBookCoverAspectRatio, useCurrentLibrary } from '@/api/libraries'
import type { ShelfLibraryItem } from '@/api/types/bookshelf'
import type { BookMedia, LibraryItem, PodcastEpisode, PodcastMedia } from '@/api/types/library-item'
import { bus } from '@/lib/bus'
import { cn } from '@/lib/cn'
import { Constants } from '@/lib/constants'
import { getLibraryItemCoverSrc, placeholderCoverSrc } from '@/lib/covers'
import { bytesPretty, elapsedPrettyExtended, formatDate, formatDatetime } from '@/lib/format'
import { api } from '@/lib/http'
import { getString, useStrings } from '@/lib/i18n'
import { getMediaProgress, isAdminOrUp, userCan } from '@/lib/permissions'
import { toast } from '@/lib/toast'
import { useLibraryStore } from '@/stores/library'
import { isMediaQueued, isStreamingFromDifferentLibrary, usePlayerStore, type QueueItem } from '@/stores/player'
import { useSession } from '@/stores/session'
import { useUiStore, type EditItemTab } from '@/stores/ui'
import { useUserSettings } from '@/stores/user-settings'
import { Tooltip } from '../ui/Tooltip'
import { ExplicitIndicator } from '../widgets/ExplicitIndicator'
import { LoadingSpinner } from '../widgets/LoadingSpinner'
import { MoreMenu, type MoreMenuItem } from '../widgets/MoreMenu'

export interface LazyBookCardProps {
  index: number
  /** Legacy `bookMount` (the bookshelf passed the item through `setEntity`; here it is always this prop). */
  bookMount: ShelfLibraryItem | null | undefined
  /** Mounted by `LazyBookshelf`, which in legacy set the item through `setEntity` and left the `bookMount` prop unset. */
  fromBookshelf?: boolean
  width?: number
  height?: number
  bookshelfView?: number
  orderBy?: string | null
  filterBy?: string | null
  sortingIgnorePrefix?: boolean
  continueListeningShelf?: boolean
  className?: string
  style?: CSSProperties
  /** Legacy `@edit` for an item (pencil, more menu Files / Match). */
  onEdit?: (libraryItem: LibraryItem, tab?: EditItemTab) => void
  /** Legacy `@edit` of a recent-episode card. */
  onEditEpisode?: (p: { libraryItem: LibraryItem; episode: PodcastEpisode }) => void
  /** Legacy `@editPodcast` (more menu of a recent-episode card). */
  onEditPodcast?: (libraryItem: LibraryItem) => void
  /** Legacy `@select`. */
  onSelect?: (p: { entity: ShelfLibraryItem; shiftKey: boolean }) => void
}

const show = (visible: unknown): CSSProperties | undefined => (visible ? undefined : { display: 'none' })

/** Legacy `cards/LazyBookCard.vue`. */
export function LazyBookCard({ index, bookMount, fromBookshelf, width, height = 192, bookshelfView, orderBy, filterBy: _filterBy, sortingIgnorePrefix, continueListeningShelf, className, style, onEdit, onEditEpisode, onEditPodcast, onSelect }: LazyBookCardProps) {
  const strings = useStrings()
  const navigate = useNavigate()
  const bookCoverAspectRatio = useBookCoverAspectRatio()
  const currentLibrary = useCurrentLibrary()
  const currentLibraryId = useLibraryStore((s) => s.currentLibraryId)
  const sizeMultiplier = useUserSettings((s) => s.settings.bookshelfCoverSize / 120)
  const showSubtitlesSetting = useUserSettings((s) => s.settings.showSubtitles)
  const user = useSession((s) => s.user)
  const dateFormat = useSession((s) => s.serverSettings?.dateFormat)
  const timeFormat = useSession((s) => s.serverSettings?.timeFormat)
  const ereaderDevices = useSession((s) => s.ereaderDevices)
  const processingBatch = useUiStore((s) => s.processingBatch)
  const selectedMediaItems = useUiStore((s) => s.selectedMediaItems)
  const streamLibraryItem = usePlayerStore((s) => s.streamLibraryItem)
  const streamEpisodeId = usePlayerStore((s) => s.streamEpisodeId)
  const queueItems = usePlayerStore((s) => s.queueItems)

  const [isHovering, setIsHovering] = useState(false)
  const [isMoreMenuOpen, setIsMoreMenuOpen] = useState(false)
  const [processing, setProcessing] = useState(false)
  const [imageReady, setImageReady] = useState(false)
  const [showCoverBg, setShowCoverBg] = useState(false)
  const [displayTitleTruncated, setDisplayTitleTruncated] = useState(false)
  const [displaySubtitleTruncated, setDisplaySubtitleTruncated] = useState(false)
  const coverRef = useRef<HTMLImageElement>(null)
  const coverBgRef = useRef<HTMLDivElement>(null)
  const displayTitleRef = useRef<HTMLParagraphElement>(null)
  const displaySubtitleRef = useRef<HTMLParagraphElement>(null)

  const libraryItem = bookMount ?? null
  const _libraryItem: Partial<ShelfLibraryItem> = libraryItem ?? {}
  const coverHeight = height * sizeMultiplier
  const coverWidth = width || coverHeight / bookCoverAspectRatio
  const isFile = _libraryItem.isFile
  const media = (_libraryItem.media ?? {}) as Partial<BookMedia> & Partial<PodcastMedia>
  const mediaMetadata = (media.metadata ?? {}) as Partial<BookMedia['metadata']> & Partial<PodcastMedia['metadata']>
  const isPodcast = _libraryItem.mediaType === 'podcast' || currentLibrary?.mediaType === 'podcast'
  const isExplicit = mediaMetadata.explicit || false
  const bookCoverSrc = getLibraryItemCoverSrc(libraryItem, placeholderCoverSrc)
  const libraryItemId = _libraryItem.id ?? ''
  // Only included when filtering by series or collapse series or Continue Series shelf on home page; a single series then
  const series = mediaMetadata.series as unknown as { id: string; name: string; sequence?: string | null } | undefined
  const collapsedSeries = _libraryItem.collapsedSeries
  const seriesName = collapsedSeries?.name ? collapsedSeries.name : series?.name || null
  const seriesSequence = series?.sequence || null
  const libraryId = _libraryItem.libraryId
  const ebookFormat = media.ebookFormat
  // `tracks` on expanded items, `numTracks` on minified ones
  const tracks = (media as { tracks?: unknown[] }).tracks
  const numTracks = tracks ? tracks.length : media.numTracks || 0
  const numEpisodes = media.numEpisodes || 0
  const numEpisodesIncomplete = _libraryItem.numEpisodesIncomplete || 0
  const recentEpisode = _libraryItem.recentEpisode
  const recentEpisodeNumber = !recentEpisode ? null : recentEpisode.episode ? recentEpisode.episode.replace(/^#/, '') : ''
  const booksInSeries = collapsedSeries?.numBooks || 0
  const seriesSequenceList = collapsedSeries?.seriesSequenceList || null
  const libraryItemIdsInSeries = collapsedSeries?.libraryItemIds || []
  const hasCover = !!media.coverPath
  const title = mediaMetadata.title || ''
  const playIconFontSize = Math.max(2, 3 * sizeMultiplier)
  const author = isPodcast ? mediaMetadata.author : mediaMetadata.authorName
  const authorLF = mediaMetadata.authorNameLF
  const isAlternativeBookshelfView = bookshelfView === Constants.BookshelfView.DETAIL
  const isAuthorBookshelfView = bookshelfView === Constants.BookshelfView.AUTHOR

  const ignorePrefix = orderBy === 'media.metadata.title' && sortingIgnorePrefix
  let displayTitle: string | undefined
  if (recentEpisode) displayTitle = recentEpisode.title
  else if (collapsedSeries) displayTitle = ignorePrefix ? collapsedSeries.nameIgnorePrefix : collapsedSeries.name
  else displayTitle = ignorePrefix ? mediaMetadata.titleIgnorePrefix || ' ' : title || ' '

  let displaySubtitle = ''
  if (!libraryItem) displaySubtitle = ' '
  else if (collapsedSeries) displaySubtitle = `${collapsedSeries.numBooks} ${strings.LabelBooks}`
  else if (mediaMetadata.subtitle) displaySubtitle = mediaMetadata.subtitle
  else if (mediaMetadata.seriesName) displaySubtitle = mediaMetadata.seriesName

  let displayLineTwo: string | null | undefined
  if (recentEpisode) displayLineTwo = title
  else if (isPodcast) displayLineTwo = author
  else if (collapsedSeries) displayLineTwo = ''
  else if (isAuthorBookshelfView) displayLineTwo = mediaMetadata.publishedYear || ''
  else if (orderBy === 'media.metadata.authorNameLF') displayLineTwo = authorLF
  else displayLineTwo = author

  const episodeProgress = recentEpisode ? getMediaProgress(user, libraryItemId, recentEpisode.id) : null
  const userProgress = episodeProgress || getMediaProgress(user, libraryItemId)
  const isEBookOnly = !numTracks && ebookFormat
  const useEBookProgress = !userProgress || userProgress.progress ? false : (userProgress.ebookProgress ?? 0) > 0
  let seriesProgressPercent = 0
  if (libraryItemIdsInSeries.length) {
    let progressPercent = 0
    for (const lid of libraryItemIdsInSeries) {
      const progress = getMediaProgress(user, lid)
      if (progress) progressPercent += progress.isFinished ? 1 : useEBookProgress ? progress.ebookProgress || 0 : progress.progress || 0
    }
    seriesProgressPercent = progressPercent / libraryItemIdsInSeries.length
  }
  const seriesIsFinished = !libraryItemIdsInSeries.some((lid) => {
    const progress = getMediaProgress(user, lid)
    return !progress || !progress.isFinished
  })
  const itemIsFinished = booksInSeries ? seriesIsFinished : userProgress ? !!userProgress.isFinished : false
  const userProgressPercent = Math.max(Math.min(1, itemIsFinished ? 1 : booksInSeries ? seriesProgressPercent : useEBookProgress ? userProgress?.ebookProgress || 0 : userProgress?.progress || 0), 0)

  let displaySortLine: string | null = null
  if (collapsedSeries) displaySortLine = null
  else if (orderBy === 'mtimeMs') displaySortLine = getString('LabelFileModifiedDate', [formatDate(_libraryItem.mtimeMs, dateFormat)])
  else if (orderBy === 'birthtimeMs') displaySortLine = getString('LabelFileBornDate', [formatDate(_libraryItem.birthtimeMs, dateFormat)])
  else if (orderBy === 'addedAt') displaySortLine = getString('LabelAddedDate', [formatDate(_libraryItem.addedAt, dateFormat)])
  else if (orderBy === 'media.duration') displaySortLine = strings.LabelDuration + ': ' + elapsedPrettyExtended(media.duration, false)
  else if (orderBy === 'size') displaySortLine = strings.LabelSize + ': ' + bytesPretty(_libraryItem.size as number)
  else if (orderBy === 'media.numTracks') displaySortLine = `${numEpisodes} ` + strings.LabelEpisodes
  else if (orderBy === 'media.metadata.publishedYear') displaySortLine = mediaMetadata.publishedYear ? getString('LabelPublishedDate', [mediaMetadata.publishedYear]) : ' '
  else if (orderBy === 'progress') displaySortLine = !userProgress?.lastUpdate ? ' ' : getString('LabelLastProgressDate', [formatDatetime(userProgress.lastUpdate, dateFormat, timeFormat)])
  else if (orderBy === 'progress.createdAt') displaySortLine = !userProgress?.startedAt ? ' ' : getString('LabelStartedDate', [formatDatetime(userProgress.startedAt, dateFormat, timeFormat)])
  else if (orderBy === 'progress.finishedAt') displaySortLine = !userProgress?.finishedAt ? ' ' : getString('LabelFinishedDate', [formatDatetime(userProgress.finishedAt, dateFormat, timeFormat)])

  const isMissing = _libraryItem.isMissing
  const isInvalid = _libraryItem.isInvalid
  const showError = recentEpisode ? false : isMissing || isInvalid
  const libraryItemIdStreaming = streamLibraryItem?.id ?? null
  const isStreaming = libraryItemIdStreaming === libraryItemId
  const isQueued = isMediaQueued({ streamLibraryItem, streamEpisodeId, queueItems }, libraryItemId, recentEpisode ? recentEpisode.id : null)
  const streamingFromDifferentLibrary = isStreamingFromDifferentLibrary({ streamLibraryItem, streamEpisodeId, queueItems }, currentLibraryId)
  const isSelectionMode = selectedMediaItems.length > 0
  const selected = isSelectionMode && selectedMediaItems.some((i) => i.id === libraryItemId)
  const showPlayButton = !isSelectionMode && !isMissing && !isInvalid && !isStreaming && (numTracks || recentEpisode)
  const showReadButton = !isSelectionMode && !showPlayButton && ebookFormat
  let errorText = 'Unknown Error'
  if (isMissing) errorText = 'Item directory is missing!'
  else if (isInvalid) errorText = isPodcast ? 'Podcast has no episodes' : 'Item has no audio tracks & ebook'

  const userCanUpdate = userCan(user, 'update')
  const userCanDelete = userCan(user, 'delete')
  const userIsAdminOrUp = isAdminOrUp(user)
  const rssFeed = booksInSeries ? null : _libraryItem.rssFeed || null
  const mediaItemShare = _libraryItem.mediaItemShare || null
  const showSubtitles = !isPodcast && showSubtitlesSetting
  const titleCleaned = !title ? '' : title.length > 60 ? title.slice(0, 57) + '...' : title
  const authorCleaned = !author ? '' : author.length > 30 ? author.slice(0, 27) + '...' : author

  const moreMenuItems: MoreMenuItem[] = []
  if (recentEpisode) {
    moreMenuItems.push({ func: 'editPodcast', text: strings.ButtonEditPodcast }, { func: 'toggleFinished', text: itemIsFinished ? strings.MessageMarkAsNotFinished : strings.MessageMarkAsFinished }, { func: 'openPlaylists', text: strings.LabelAddToPlaylist })
    if (continueListeningShelf) moreMenuItems.push({ func: 'removeFromContinueListening', text: strings.ButtonRemoveFromContinueListening })
    if (libraryItemIdStreaming && !streamingFromDifferentLibrary) {
      if (!isQueued) moreMenuItems.push({ func: 'addToQueue', text: strings.ButtonQueueAddItem })
      else if (!isStreaming) moreMenuItems.push({ func: 'removeFromQueue', text: strings.ButtonQueueRemoveItem })
    }
  } else {
    if (!isPodcast) {
      moreMenuItems.push({ func: 'toggleFinished', text: itemIsFinished ? strings.MessageMarkAsNotFinished : strings.MessageMarkAsFinished })
      if (userCanUpdate) moreMenuItems.push({ func: 'openCollections', text: strings.LabelAddToCollection })
      if (numTracks) {
        moreMenuItems.push({ func: 'openPlaylists', text: strings.LabelAddToPlaylist })
        if (userIsAdminOrUp) moreMenuItems.push({ func: 'openShare', text: strings.LabelShare })
      }
      if (ebookFormat && ereaderDevices?.length) {
        moreMenuItems.push({ text: strings.LabelSendEbookToDevice, subitems: ereaderDevices.map((d) => ({ text: d.name, func: 'sendToDevice', data: d.name })) })
      }
    }
    if (userCanUpdate) moreMenuItems.push({ func: 'showEditModalFiles', text: strings.HeaderFiles }, { func: 'showEditModalMatch', text: strings.HeaderMatch })
    if (userIsAdminOrUp && !isFile) moreMenuItems.push({ func: 'rescan', text: strings.ButtonReScan })
    if (series && !fromBookshelf) moreMenuItems.push({ func: 'removeSeriesFromContinueListening', text: strings.ButtonRemoveSeriesFromContinueSeries })
    if (continueListeningShelf) moreMenuItems.push({ func: 'removeFromContinueListening', text: isEBookOnly ? strings.ButtonRemoveFromContinueReading : strings.ButtonRemoveFromContinueListening })
    if (!isPodcast && libraryItemIdStreaming && !streamingFromDifferentLibrary) {
      if (!isQueued) moreMenuItems.push({ func: 'addToQueue', text: strings.ButtonQueueAddItem })
      else if (!isStreaming) moreMenuItems.push({ func: 'removeFromQueue', text: strings.ButtonQueueRemoveItem })
    }
    if (userCanDelete) moreMenuItems.push({ func: 'deleteLibraryItem', text: strings.ButtonDelete })
  }

  // Legacy setEntity: measure title truncation after the item renders.
  useLayoutEffect(() => {
    if (displayTitleRef.current) setDisplayTitleTruncated(displayTitleRef.current.scrollWidth > displayTitleRef.current.clientWidth)
    if (displaySubtitleRef.current) setDisplaySubtitleTruncated(displaySubtitleRef.current.scrollWidth > displaySubtitleRef.current.clientWidth)
  }, [libraryItem, displayTitle, displaySubtitle])

  useEffect(() => {
    if (showCoverBg && coverBgRef.current) coverBgRef.current.style.backgroundImage = `url("${bookCoverSrc}")`
  }, [showCoverBg, bookCoverSrc])

  const queueItemFor = (): QueueItem => ({ libraryItemId, libraryId: libraryId ?? '', episodeId: null, title, subtitle: author ?? '', caption: '', duration: media.duration || null, coverPath: media.coverPath || null })

  const { showConfirm, openGlobalModal, openReader } = useUiStore.getState()
  const item = libraryItem as LibraryItem

  const toggleFinished = (confirmed = false) => {
    if (!itemIsFinished && userProgressPercent > 0 && !confirmed) {
      showConfirm({ message: getString('MessageConfirmMarkItemFinished', [displayTitle ?? '']), callback: (ok) => ok && toggleFinished(true), type: 'yesNo' })
      return
    }
    const updatePayload = { isFinished: !itemIsFinished }
    setProcessing(true)
    let apiEndpoint = `/api/me/progress/${libraryItemId}`
    if (recentEpisode) apiEndpoint += `/${recentEpisode.id}`
    api
      .patch(apiEndpoint, updatePayload)
      .then(() => setProcessing(false))
      .catch((error: unknown) => {
        console.error('Failed', error)
        setProcessing(false)
        toast.error(updatePayload.isFinished ? strings.ToastItemMarkedAsFinishedFailed : strings.ToastItemMarkedAsNotFinishedFailed)
      })
  }

  const rescan = () => {
    if (processing) return
    setProcessing(true)
    api
      .post<{ result?: string }>(`/api/items/${libraryItemId}/scan`)
      .then((data) => {
        const result = data.result
        if (!result) toast.error(getString('ToastRescanFailed', [displayTitle ?? '']))
        else if (result === 'UPDATED') toast.success(strings.ToastRescanUpdated)
        else if (result === 'UPTODATE') toast.success(strings.ToastRescanUpToDate)
        else if (result === 'REMOVED') toast.error(strings.ToastRescanRemoved)
      })
      .catch((error: unknown) => {
        console.error('Failed to scan library item', error)
        toast.error(strings.ToastScanFailed)
      })
      .finally(() => setProcessing(false))
  }

  const sendToDevice = (deviceName: string) => {
    showConfirm({
      message: getString('MessageConfirmSendEbookToDevice', [ebookFormat ?? '', title, deviceName]),
      callback: (confirmed) => {
        if (!confirmed) return
        setProcessing(true)
        api
          .post(`/api/emails/send-ebook-to-device`, { libraryItemId, deviceName })
          .then(() => toast.success(getString('ToastSendEbookToDeviceSuccess', [deviceName])))
          .catch((error: unknown) => {
            console.error('Failed to send ebook to device', error)
            toast.error(strings.ToastSendEbookToDeviceFailed)
          })
          .finally(() => setProcessing(false))
      },
      type: 'yesNo'
    })
  }

  const removeSeriesFromContinueListening = () => {
    if (!series) return
    setProcessing(true)
    api
      .get(`/api/me/series/${series.id}/remove-from-continue-listening`)
      .then((data) => console.log('User updated', data))
      .catch((error: unknown) => {
        console.error('Failed to remove series from home', error)
        toast.error(strings.ToastFailedToUpdate)
      })
      .finally(() => setProcessing(false))
  }

  const removeFromContinueListening = () => {
    if (!userProgress) return
    setProcessing(true)
    api
      .get(`/api/me/progress/${userProgress.id}/remove-from-continue-listening`)
      .then((data) => console.log('User updated', data))
      .catch((error: unknown) => {
        console.error('Failed to hide item from home', error)
        toast.error(strings.ToastFailedToUpdate)
      })
      .finally(() => setProcessing(false))
  }

  const addToQueue = () => {
    let queueItem: QueueItem
    if (recentEpisode) {
      queueItem = {
        libraryItemId,
        libraryId: libraryId ?? '',
        episodeId: recentEpisode.id,
        title: recentEpisode.title,
        subtitle: mediaMetadata.title ?? '',
        caption: recentEpisode.publishedAt ? getString('LabelPublishedDate', [formatDate(recentEpisode.publishedAt, dateFormat)]) : strings.LabelUnknownPublishDate,
        duration: recentEpisode.audioFile?.duration || null,
        coverPath: media.coverPath || null
      }
    } else {
      queueItem = queueItemFor()
    }
    usePlayerStore.getState().addItemToQueue(queueItem)
  }

  const removeFromQueue = () => usePlayerStore.getState().removeItemFromQueue({ libraryItemId, episodeId: recentEpisode ? recentEpisode.id : null })

  const deleteLibraryItem = () => {
    showConfirm({
      message: strings.MessageConfirmDeleteLibraryItem,
      checkboxLabel: strings.LabelDeleteFromFileSystemCheckbox,
      yesButtonText: strings.ButtonDelete,
      yesButtonColor: 'error',
      checkboxDefaultValue: !Number(localStorage.getItem('softDeleteDefault') || 0),
      callback: (confirmed, hardDelete) => {
        if (!confirmed) return
        localStorage.setItem('softDeleteDefault', hardDelete ? '0' : '1')
        setProcessing(true)
        api
          .delete(`/api/items/${libraryItemId}?hard=${hardDelete ? 1 : 0}`)
          .then(() => toast.success(strings.ToastItemDeletedSuccess))
          .catch((error: unknown) => {
            console.error('Failed to delete item', error)
            toast.error(strings.ToastItemDeletedFailed)
          })
          .finally(() => setProcessing(false))
      },
      type: 'yesNo'
    })
  }

  const menuAction = ({ func, data }: { func?: string; data?: unknown }) => {
    if (!libraryItem) return
    switch (func) {
      case 'editPodcast':
        return onEditPodcast?.(item)
      case 'toggleFinished':
        return toggleFinished()
      case 'openCollections':
        return openGlobalModal({ kind: 'collections', libraryItem: item })
      case 'openPlaylists':
        return openGlobalModal({ kind: 'playlists', items: [{ libraryItem: item, episode: recentEpisode }] })
      case 'openShare':
        return openGlobalModal({ kind: 'share', libraryItem: item, share: mediaItemShare })
      case 'sendToDevice':
        return sendToDevice(String(data))
      case 'showEditModalFiles':
        return onEdit?.(item, 'files')
      case 'showEditModalMatch':
        return onEdit?.(item, 'match')
      case 'rescan':
        return rescan()
      case 'removeSeriesFromContinueListening':
        return removeSeriesFromContinueListening()
      case 'removeFromContinueListening':
        return removeFromContinueListening()
      case 'addToQueue':
        return addToQueue()
      case 'removeFromQueue':
        return removeFromQueue()
      case 'deleteLibraryItem':
        return deleteLibraryItem()
    }
  }

  const selectBtnClick = (evt: MouseEvent) => {
    if (processingBatch || !libraryItem) return
    onSelect?.({ entity: libraryItem, shiftKey: evt.shiftKey })
  }

  const clickCard = (e: MouseEvent) => {
    if (processing) return
    if (isSelectionMode) {
      e.stopPropagation()
      e.preventDefault()
      selectBtnClick(e)
    } else if (collapsedSeries) {
      void navigate({ to: `/library/${libraryId}/series/${collapsedSeries.id}` })
    } else {
      void navigate({ to: `/item/${libraryItemId}` })
    }
  }

  const editClick = () => {
    if (!libraryItem) return
    if (recentEpisode) return onEditEpisode?.({ libraryItem: item, episode: recentEpisode })
    onEdit?.(item)
  }

  const clickReadEBook = async () => {
    const fullItem = await api.get<LibraryItem>(`/api/items/${libraryItemId}?expanded=1`).catch(() => {
      console.error('Failed to get lirbary item', libraryItemId)
      return null
    })
    if (!fullItem) return
    openReader({ libraryItem: fullItem, keepProgress: true, fileId: null })
  }

  const play = async () => {
    const queue: QueueItem[] = []
    if (recentEpisode) {
      // Podcast episode: queue it and the later unfinished episodes
      setProcessing(true)
      const fullLibraryItem = await api.get<LibraryItem>(`/api/items/${libraryItemId}`).catch((err: unknown) => {
        console.error('Failed to fetch library item', err)
        return null
      })
      setProcessing(false)
      const episodes = fullLibraryItem?.mediaType === 'podcast' ? fullLibraryItem.media.episodes : undefined
      if (episodes) {
        // Sort from least recent to most recent
        const sorted = [...episodes].sort((a, b) => String(a.publishedAt).localeCompare(String(b.publishedAt), undefined, { numeric: true, sensitivity: 'base' }))
        const episodeIndex = sorted.findIndex((ep) => ep.id === recentEpisode.id)
        if (episodeIndex >= 0) {
          for (const episode of sorted.slice(episodeIndex)) {
            const podcastProgress = getMediaProgress(useSession.getState().user, libraryItemId, episode.id)
            if (!podcastProgress || !podcastProgress.isFinished) {
              queue.push({
                libraryItemId,
                libraryId: libraryId ?? '',
                episodeId: episode.id,
                title: episode.title,
                subtitle: mediaMetadata.title ?? '',
                caption: episode.publishedAt ? getString('LabelPublishedDate', [formatDate(episode.publishedAt, dateFormat)]) : strings.LabelUnknownPublishDate,
                duration: episode.audioFile?.duration || null,
                coverPath: media.coverPath || null
              })
            }
          }
        }
      }
    } else {
      queue.push(queueItemFor())
    }
    bus.emit('play-item', { libraryItemId, episodeId: recentEpisode ? recentEpisode.id : null, queueItems: queue })
  }

  const imageLoaded = () => {
    setImageReady(true)
    if (coverRef.current && bookCoverSrc !== placeholderCoverSrc) {
      const { naturalWidth, naturalHeight } = coverRef.current
      const aspectRatio = naturalHeight / naturalWidth
      const arDiff = Math.abs(aspectRatio - bookCoverAspectRatio)
      // If image aspect ratio is <= 1.45 or >= 1.75 then use cover bg, otherwise stretch to fit
      setShowCoverBg(arDiff > 0.15)
    }
  }

  const prevent = (e: MouseEvent) => e.preventDefault()
  const stop = (fn: (e: MouseEvent) => void) => (e: MouseEvent) => {
    e.stopPropagation()
    e.preventDefault()
    fn(e)
  }

  const overlayClasses = cn(isSelectionMode ? 'bg-black/60' : 'bg-black/40', selected && 'border-2 border-yellow-400')

  return (
    <div id={`book-card-${index}`} tabIndex={0} style={{ minWidth: coverWidth + 'px', maxWidth: coverWidth + 'px', ...style }} className={cn('absolute rounded-xs z-10 cursor-pointer', className)} onMouseDown={prevent} onMouseUp={prevent} onMouseMove={prevent} onMouseOver={() => setIsHovering(true)} onMouseLeave={() => setIsHovering(false)} onClick={clickCard}>
      <div id={`cover-area-${index}`} data-testid="coverArea" className="relative w-full top-0 left-0 rounded-sm overflow-hidden z-10 bg-primary box-shadow-book" style={{ height: coverHeight + 'px' }}>
        {/* When cover image does not fill */}
        <div data-testid="coverBg" style={show(showCoverBg)} className="absolute top-0 left-0 w-full h-full overflow-hidden rounded-xs bg-primary">
          <div className="absolute cover-bg" ref={coverBgRef} />
        </div>

        {seriesSequenceList ? (
          <div data-testid="seriesSequenceList" className="absolute rounded-lg bg-black/90 box-shadow-md z-20 text-right" style={{ top: '0.375em', right: '0.375em', padding: '0.1em 0.25em', backgroundColor: '#78350f' }}>
            <p style={{ fontSize: '0.8em' }}>#{seriesSequenceList}</p>
          </div>
        ) : booksInSeries ? (
          <div data-testid="booksInSeries" className="absolute rounded-lg bg-black/90 box-shadow-md z-20" style={{ top: '0.375em', right: '0.375em', padding: '0.1em 0.25em', backgroundColor: '#cd9d49dd' }}>
            <p style={{ fontSize: '0.8em' }}>{booksInSeries}</p>
          </div>
        ) : null}

        <div className="w-full h-full absolute top-0 left-0 rounded-sm overflow-hidden z-10">
          <div data-testid="titleImageNotReady" style={{ padding: '0.5em', ...show(libraryItem && !imageReady) }} aria-hidden="true" className="absolute top-0 left-0 w-full h-full flex items-center justify-center">
            <p style={{ fontSize: '0.8em' }} className="text-gray-300 text-center">
              {title}
            </p>
          </div>

          {/* Cover Image */}
          {libraryItem && <img data-testid="coverImage" alt={`${displayTitle}, ${strings.LabelCover}`} ref={coverRef} aria-hidden="true" src={bookCoverSrc} className={cn('relative w-full h-full transition-opacity duration-300', showCoverBg ? 'object-contain' : 'object-fill')} onLoad={imageLoaded} style={{ opacity: imageReady ? 1 : 0 }} />}

          {/* Placeholder Cover Title & Author */}
          {!hasCover && (
            <div data-testid="placeholderTitle" className="absolute top-0 left-0 right-0 bottom-0 w-full h-full flex items-center justify-center" style={{ padding: '0.8em' }}>
              <div>
                <p data-testid="placeholderTitleText" aria-hidden="true" className="text-center" style={{ color: 'rgb(247 223 187)', fontSize: '0.75em' }}>
                  {titleCleaned}
                </p>
              </div>
            </div>
          )}
          {!hasCover && (
            <div data-testid="placeholderAuthor" className="absolute left-0 right-0 w-full flex items-center justify-center" style={{ padding: '0.8em', bottom: '0.75em' }}>
              <p data-testid="placeholderAuthorText" aria-hidden="true" className="text-center" style={{ color: 'rgb(247 223 187)', opacity: 0.75, fontSize: '0.6em' }}>
                {authorCleaned}
              </p>
            </div>
          )}

          {/* No progress shown for podcasts (unless showing podcast episode) */}
          {(!isPodcast || episodeProgress) && <div data-testid="progressBar" className={cn('absolute bottom-0 left-0 h-1e max-w-full z-20 rounded-b box-shadow-progressbar', itemIsFinished ? 'bg-success' : 'bg-yellow-400')} style={{ width: coverWidth * userProgressPercent + 'px' }} />}

          {/* Overlay is not shown if collapsing series in library */}
          <div data-testid="overlay" style={show(!booksInSeries && libraryItem && (isHovering || isSelectionMode || isMoreMenuOpen) && !processing)} className={cn('w-full h-full absolute top-0 left-0 z-10 bg-black rounded-sm md:block', overlayClasses)}>
            <div data-testid="playButton" style={show(showPlayButton)} className="h-full flex items-center justify-center pointer-events-none">
              <div className="hover:text-white text-gray-200 hover:scale-110 transform duration-200 pointer-events-auto" onClick={stop(() => void play())}>
                <span className="material-symbols fill" style={{ fontSize: playIconFontSize + 'em' }}>
                  play_arrow
                </span>
              </div>
            </div>

            <div data-testid="readButton" style={show(showReadButton)} className="h-full flex items-center justify-center pointer-events-none">
              <div className="hover:text-white text-gray-200 hover:scale-110 transform duration-200 pointer-events-auto" onClick={stop(() => void clickReadEBook())}>
                <span className="material-symbols" style={{ fontSize: playIconFontSize + 'em' }}>
                  auto_stories
                </span>
              </div>
            </div>

            {userCanUpdate && (
              <div data-testid="editButton" style={{ padding: '0.375em', ...show(!isSelectionMode) }} className="absolute cursor-pointer hover:text-yellow-300 hover:scale-125 transform duration-150 top-0 right-0" onClick={stop(editClick)}>
                <span className="material-symbols" style={{ fontSize: '1em' }}>
                  edit
                </span>
              </div>
            )}

            {/* Radio button */}
            {!isAuthorBookshelfView && (
              <div data-testid="selectedRadioButton" className="absolute cursor-pointer hover:text-yellow-300 hover:scale-125 transform duration-100" style={{ top: '0.375em', left: '0.375em' }} onClick={stop(selectBtnClick)}>
                <span className={cn('material-symbols', selected && 'text-yellow-400')} style={{ fontSize: '1.25em' }}>
                  {selected ? 'radio_button_checked' : 'radio_button_unchecked'}
                </span>
              </div>
            )}

            {/* More Menu Icon */}
            <MoreMenu items={moreMenuItems} open={isMoreMenuOpen} onOpenChange={setIsMoreMenuOpen} onAction={menuAction}>
              <div data-testid="moreButton" style={{ bottom: '0.375em', right: '0.375em', ...show(!isSelectionMode && moreMenuItems.length) }} className="md:block absolute cursor-pointer hover:text-yellow-300 300 hover:scale-125 transform duration-150" onClick={(e) => e.stopPropagation()}>
                <span className="material-symbols" style={{ fontSize: '1.2em' }}>
                  more_vert
                </span>
              </div>
            </MoreMenu>

            {ebookFormat && (
              <div data-testid="ebookFormat" className="absolute" style={{ bottom: '0.375em', left: '0.375em' }}>
                <span className="text-white/80" style={{ fontSize: '0.8em' }}>
                  {ebookFormat}
                </span>
              </div>
            )}
          </div>

          {/* Processing/loading spinner overlay */}
          {processing && (
            <div data-testid="loadingSpinner" className="w-full h-full absolute top-0 left-0 z-10 bg-black/40 rounded-sm flex items-center justify-center">
              <LoadingSpinner size="la-lg" />
            </div>
          )}

          {/* Series name overlay */}
          {booksInSeries > 0 && libraryItem && isHovering && (
            <div data-testid="seriesNameOverlay" className="w-full h-full absolute top-0 left-0 z-10 bg-black/60 rounded-sm flex items-center justify-center" style={{ padding: '1em' }}>
              {seriesName && (
                <p className="text-gray-200 text-center" style={{ fontSize: '1.1em' }}>
                  {seriesName}
                </p>
              )}
            </div>
          )}

          {/* Error widget */}
          {showError && (
            <Tooltip text={errorText} className="absolute bottom-4e left-0 z-10">
              <div data-testid="errorTooltip" style={{ height: '1.5em', width: '2.5em' }} className="bg-error rounded-r-full shadow-md flex items-center justify-end border-r border-b border-red-300">
                <span className="material-symbols text-red-100 pr-1e" style={{ fontSize: '0.875em' }}>
                  priority_high
                </span>
              </div>
            </Tooltip>
          )}

          {/* rss feed icon */}
          {rssFeed && !isSelectionMode && !isHovering && (
            <div data-testid="rssFeed" className="absolute text-success top-0 left-0 z-10" style={{ padding: '0.375em' }}>
              <span className="material-symbols" aria-hidden="true" style={{ fontSize: '1.5em' }}>
                rss_feed
              </span>
            </div>
          )}
          {/* media item shared icon */}
          {mediaItemShare && !isSelectionMode && !isHovering && (
            <div data-testid="mediaItemShare" className="absolute text-success left-0 z-10" style={{ padding: '0.375em', top: rssFeed ? '2em' : '0px' }}>
              <span className="material-symbols" aria-hidden="true" style={{ fontSize: '1.5em' }}>
                public
              </span>
            </div>
          )}

          {/* Series sequence */}
          {seriesSequence && !isHovering && !isSelectionMode && (
            <div data-testid="seriesSequence" className="absolute rounded-lg bg-black/90 box-shadow-md z-10" style={{ top: '0.375em', right: '0.375em', padding: '0.1em 0.25em' }}>
              <p style={{ fontSize: '0.8em' }}>#{seriesSequence}</p>
            </div>
          )}

          {/* Podcast Episode # */}
          {recentEpisodeNumber !== null && !isHovering && !isSelectionMode && !processing ? (
            <div data-testid="podcastEpisodeNumber" className="absolute rounded-lg bg-black/90 box-shadow-md z-10" style={{ top: '0.375em', right: '0.375em', padding: '0.1em 0.25em' }}>
              <p style={{ fontSize: '0.8em' }}>
                Episode
                {recentEpisodeNumber && <span> #{recentEpisodeNumber}</span>}
              </p>
            </div>
          ) : !numEpisodesIncomplete && numEpisodes && !isHovering && !isSelectionMode ? (
            <div data-testid="numEpisodes" className="absolute rounded-full bg-black/90 box-shadow-md z-10 flex items-center justify-center" style={{ top: '0.375em', right: '0.375em', width: '1.25em', height: '1.25em' }}>
              <p style={{ fontSize: '0.8em' }} role="status" aria-label={strings.LabelNumberOfEpisodes}>
                {numEpisodes}
              </p>
            </div>
          ) : numEpisodesIncomplete && !isHovering && !isSelectionMode ? (
            <div data-testid="numEpisodesIncomplete" className="absolute rounded-full bg-yellow-400 text-black font-semibold box-shadow-md z-10 flex items-center justify-center" style={{ top: '0.375em', right: '0.375em', width: '1.25em', height: '1.25em' }}>
              <p style={{ fontSize: '0.8em' }}>{numEpisodesIncomplete}</p>
            </div>
          ) : null}
        </div>
      </div>

      {/* Alternative bookshelf title/author/sort */}
      {(isAlternativeBookshelfView || isAuthorBookshelfView) && (
        <div data-testid="detailBottom" id={`description-area-${index}`} dir="auto" className="relative mt-2e mb-2e left-0 z-50 w-full">
          <div style={{ fontSize: '0.9em' }}>
            {displayTitle && (
              <Tooltip text={displayTitle} disabled={!displayTitleTruncated} direction="bottom" delayOnShow={500} className="flex items-center">
                <p data-testid="title" ref={displayTitleRef} className="truncate">
                  {displayTitle}
                </p>
                {isExplicit && <ExplicitIndicator />}
              </Tooltip>
            )}
          </div>
          {showSubtitles && (
            <Tooltip text={displaySubtitle} disabled={!displaySubtitleTruncated} direction="bottom" delayOnShow={500} className="flex items-center">
              <p data-testid="subtitle" className="truncate" ref={displaySubtitleRef} style={{ fontSize: '0.6em' }}>
                {displaySubtitle}
              </p>
            </Tooltip>
          )}
          <p data-testid="line2" className="truncate text-gray-400" style={{ fontSize: '0.8em' }}>
            {displayLineTwo || ' '}
          </p>
          {displaySortLine && (
            <p data-testid="line3" className="truncate text-gray-400" style={{ fontSize: '0.8em' }}>
              {displaySortLine}
            </p>
          )}
        </div>
      )}
    </div>
  )
}
