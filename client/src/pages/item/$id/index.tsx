import { Link, useNavigate, useParams } from '@tanstack/react-router'
import { Fragment, useLayoutEffect, useRef, useState } from 'react'
import { useItemPageItem } from '@/api/item-page'
import { useBookCoverAspectRatio } from '@/api/libraries'
import type { ExpandedBookMedia, ItemPageLibraryItem, PodcastFeedResponse } from '@/api/types/item-page'
import type { MediaItemShare, PodcastEpisodeDownload, PodcastFeedEpisode, RssFeed, RssFeedEntity } from '@/api/types/misc'
import type { AudioBookmark } from '@/api/types/user'
import { LibraryItemDetails } from '@/components/content/LibraryItemDetails'
import { BookCover } from '@/components/covers/BookCover'
import { BookmarksModal } from '@/components/modals/BookmarksModal'
import { EpisodeFeed } from '@/components/modals/podcast/EpisodeFeed'
import { ChaptersTable } from '@/components/tables/ChaptersTable'
import { EbookFilesTable } from '@/components/tables/EbookFilesTable'
import { LibraryFilesTable } from '@/components/tables/LibraryFilesTable'
import { LazyEpisodesTable, type LazyEpisodesTableHandle } from '@/components/tables/podcast/LazyEpisodesTable'
import { TracksTable } from '@/components/tables/TracksTable'
import { Btn } from '@/components/ui/Btn'
import { ContextMenuDropdown, type ContextMenuItem } from '@/components/ui/ContextMenuDropdown'
import { IconBtn } from '@/components/ui/IconBtn'
import { ReadIconBtn } from '@/components/ui/ReadIconBtn'
import { Tooltip } from '@/components/ui/Tooltip'
import { AbridgedIndicator } from '@/components/widgets/AbridgedIndicator'
import { ExplicitIndicator } from '@/components/widgets/ExplicitIndicator'
import { LoadingSpinner } from '@/components/widgets/LoadingSpinner'
import { bus } from '@/lib/bus'
import { cn } from '@/lib/cn'
import { downloadFile } from '@/lib/download'
import { elapsedPretty, formatDate, secondsToTimestamp } from '@/lib/format'
import { api, apiUrl } from '@/lib/http'
import { supplant, useStrings } from '@/lib/i18n'
import { getBookmarksForItem, getMediaProgress, isAdminOrUp, userCan } from '@/lib/permissions'
import { useSocketEvent } from '@/lib/socket'
import { toast } from '@/lib/toast'
import { useLibraryStore } from '@/stores/library'
import { isMediaQueued, isStreamingFromDifferentLibrary, usePlayerStore, type QueueItem } from '@/stores/player'
import { session, useSession } from '@/stores/session'
import { useUiStore } from '@/stores/ui'
import './index.css'

const bookCoverWidth = 208

/** Legacy `pages/item/_id/index.vue`. The route loaded the item; this reads it from the Query cache. */
export function Page() {
  const { id } = useParams({ from: '/_authed/item/$id/' })
  const { data: libraryItem } = useItemPageItem(id)
  if (!libraryItem) return null
  // A new item gets fresh page state (legacy asyncData re-created the page).
  return <ItemPage key={id} libraryItem={libraryItem} />
}

function ItemPage({ libraryItem }: { libraryItem: ItemPageLibraryItem }) {
  const strings = useStrings()
  const navigate = useNavigate()
  const user = useSession((s) => s.user)
  const dateFormat = useSession((s) => s.serverSettings?.dateFormat)
  const ereaderDevices = useSession((s) => s.ereaderDevices)
  const currentLibraryId = useLibraryStore((s) => s.currentLibraryId)
  const bookCoverAspectRatio = useBookCoverAspectRatio()
  const streamLibraryItem = usePlayerStore((s) => s.streamLibraryItem)
  const isQueued = usePlayerStore((s) => isMediaQueued(s, libraryItem.id))
  const streamingFromDifferentLibrary = usePlayerStore((s) => isStreamingFromDifferentLibrary(s, currentLibraryId))

  // The include-only fields: socket `item_updated` sends the item without them, so the page keeps its own copy (legacy data).
  const [rssFeed, setRssFeed] = useState<RssFeed | null>(libraryItem.rssFeed || null)
  const [mediaItemShare, setMediaItemShare] = useState<MediaItemShare | null>(libraryItem.mediaItemShare || null)
  const [episodeDownloadsQueued, setEpisodeDownloadsQueued] = useState<PodcastEpisodeDownload[]>(libraryItem.episodeDownloadsQueued || [])
  const [episodesDownloading, setEpisodesDownloading] = useState<PodcastEpisodeDownload[]>(libraryItem.episodesDownloading || [])
  const [resettingProgress, setResettingProgress] = useState(false)
  const [isProcessingReadUpdate, setIsProcessingReadUpdate] = useState(false)
  const [fetchingRSSFeed, setFetchingRSSFeed] = useState(false)
  const [showPodcastEpisodeFeed, setShowPodcastEpisodeFeed] = useState(false)
  const [podcastFeedEpisodes, setPodcastFeedEpisodes] = useState<PodcastFeedEpisode[]>([])
  const [showBookmarksModal, setShowBookmarksModal] = useState(false)
  const [isDescriptionClamped, setIsDescriptionClamped] = useState(false)
  const [showFullDescription, setShowFullDescription] = useState(false)
  const descriptionRef = useRef<HTMLDivElement>(null)
  const episodesTableRef = useRef<LazyEpisodesTableHandle>(null)

  const libraryItemId = libraryItem.id
  const libraryId = libraryItem.libraryId
  const isPodcast = libraryItem.mediaType === 'podcast'
  const isBook = libraryItem.mediaType === 'book'
  const book = libraryItem.mediaType === 'book' ? (libraryItem.media as ExpandedBookMedia) : null
  const podcast = libraryItem.mediaType === 'podcast' ? libraryItem : null
  const media = libraryItem.media
  const mediaMetadata = media.metadata
  const isMissing = libraryItem.isMissing
  const isInvalid = libraryItem.isInvalid
  const isExplicit = !!mediaMetadata.explicit
  const isAbridged = !!book?.metadata.abridged
  const chapters = book?.chapters || []
  const tracks = book?.tracks || []
  const tracksWithAudioFile = tracks.map((track) => ({ ...track, audioFile: book?.audioFiles?.find((af) => af.metadata.path === track.metadata.path) }))
  const podcastEpisodes = podcast?.media.episodes || []
  const showPlayButton = !isMissing && !isInvalid && (isPodcast ? podcastEpisodes.length > 0 : tracks.length > 0)
  const title = mediaMetadata.title || 'No Title'
  const bookSubtitle = book?.metadata.subtitle
  const podcastAuthor = podcast?.media.metadata.author || 'Unknown'
  const authors = book?.metadata.authors || []
  const seriesList = (book?.metadata.series || []).map((se) => ({ ...se, text: se.sequence ? `${se.name} #${se.sequence}` : se.name }))
  const duration = tracks.length ? book?.duration || 0 : 0
  const libraryFiles = libraryItem.libraryFiles || []
  const ebookFiles = libraryFiles.filter((lf) => lf.fileType === 'ebook')
  const ebookFile = book?.ebookFile
  const description = mediaMetadata.description || ''
  const bookmarks: AudioBookmark[] = isPodcast ? [] : getBookmarksForItem(user, libraryItemId)

  const userIsAdminOrUp = isAdminOrUp(user)
  const userCanUpdate = userCan(user, 'update')
  const userCanDelete = userCan(user, 'delete')
  const userCanDownload = userCan(user, 'download')
  const userMediaProgress = getMediaProgress(user, libraryItemId)
  const userIsFinished = !!userMediaProgress?.isFinished
  const userTimeRemaining = userMediaProgress ? (userMediaProgress.duration || duration) - userMediaProgress.currentTime : 0
  const useEBookProgress = !!userMediaProgress && !userMediaProgress.progress && (userMediaProgress.ebookProgress ?? 0) > 0
  const progressPercent = useEBookProgress ? Math.max(Math.min(1, userMediaProgress?.ebookProgress ?? 0), 0) : userMediaProgress ? Math.max(Math.min(1, userMediaProgress.progress), 0) : 0
  const userProgressStartedAt = userMediaProgress?.startedAt ?? 0
  const userProgressFinishedAt = userMediaProgress?.finishedAt ?? 0
  const isStreaming = !!streamLibraryItem && streamLibraryItem.id === libraryItemId
  const showRssFeedBtn = !rssFeed && !podcastEpisodes.length && !tracks.length ? false : userIsAdminOrUp || !!rssFeed
  const showQueueBtn = isBook && !streamingFromDifferentLibrary && !!streamLibraryItem

  useLayoutEffect(() => {
    const el = descriptionRef.current
    if (el) setIsDescriptionClamped(el.scrollHeight > el.clientHeight)
  }, [description])

  // The other page listeners of legacy; `item_updated` is the layout's global handler (writes this page's query).
  useSocketEvent('rss_feed_open', (data) => {
    if (data.entityId === libraryItemId) setRssFeed(data)
  })
  useSocketEvent('rss_feed_closed', (data) => {
    if (data.entityId === libraryItemId) setRssFeed(null)
  })
  useSocketEvent('share_open', (share) => {
    if (share.mediaItemId === media.id) setMediaItemShare(share)
  })
  useSocketEvent('share_closed', (share) => {
    if (share.mediaItemId === media.id) setMediaItemShare(null)
  })
  useSocketEvent('episode_download_queued', (download) => {
    if (download.libraryItemId === libraryItemId) setEpisodeDownloadsQueued((q) => [...q, download])
  })
  useSocketEvent('episode_download_started', (download) => {
    if (download.libraryItemId !== libraryItemId) return
    setEpisodeDownloadsQueued((q) => q.filter((d) => d.id !== download.id))
    setEpisodesDownloading((d) => [...d, download])
  })
  useSocketEvent('episode_download_finished', (download) => {
    if (download.libraryItemId !== libraryItemId) return
    setEpisodeDownloadsQueued((q) => q.filter((d) => d.id !== download.id))
    setEpisodesDownloading((d) => d.filter((x) => x.id !== download.id))
  })
  useSocketEvent('episode_download_queue_cleared', (clearedId) => {
    if (clearedId === libraryItemId) setEpisodeDownloadsQueued([])
  })

  const bookQueueItem = (): QueueItem => ({
    libraryItemId,
    libraryId,
    episodeId: null,
    title,
    subtitle: authors.map((au) => au.name).join(', '),
    caption: '',
    duration: duration || null,
    coverPath: media.coverPath || null
  })

  const playItem = (startTime: number | null = null) => {
    let episodeId: string | null = null
    const queueItems: QueueItem[] = []
    if (podcast) {
      // Uses the sorting and filtering from the episode table component
      const episodesInListeningOrder = episodesTableRef.current?.episodesList || []
      const isFinished = (epId: string) => !!getMediaProgress(user, libraryItemId, epId)?.isFinished
      // Find the first unplayed episode from the table; if all are played, use the first episode
      const episodeIndex = Math.max(
        episodesInListeningOrder.findIndex((ep) => !isFinished(ep.id)),
        0
      )
      // Legacy threw on an empty table (every episode filtered out); nothing to play then.
      if (!episodesInListeningOrder.length) return
      episodeId = episodesInListeningOrder[episodeIndex].id
      for (const episode of episodesInListeningOrder.slice(episodeIndex)) {
        if (isFinished(episode.id)) continue
        queueItems.push({
          libraryItemId,
          libraryId,
          episodeId: episode.id,
          title: episode.title,
          subtitle: title,
          caption: episode.publishedAt ? supplant(strings.LabelPublishedDate, [formatDate(episode.publishedAt, dateFormat)]) : strings.LabelUnknownPublishDate,
          duration: episode.audioFile?.duration || null,
          coverPath: media.coverPath || null
        })
      }
    } else {
      queueItems.push(bookQueueItem())
    }
    bus.emit('play-item', { libraryItemId, episodeId, startTime: startTime ?? undefined, queueItems })
  }

  const selectBookmark = (bookmark: AudioBookmark | null) => {
    if (!bookmark) return
    if (isStreaming) {
      bus.emit('playback-seek', bookmark.time)
    } else if (streamLibraryItem) {
      setShowBookmarksModal(false)
      console.log('Already streaming library item so ask about it')
      useUiStore.getState().showConfirm({
        message: `Start playback for "${title}" at ${secondsToTimestamp(bookmark.time)}?`,
        callback: (confirmed) => {
          if (confirmed) playItem(bookmark.time)
        },
        type: 'yesNo'
      })
    } else {
      playItem(bookmark.time)
    }
    setShowBookmarksModal(false)
  }

  const clearDownloadQueue = () => {
    if (!window.confirm('Are you sure you want to clear episode download queue?')) return
    api
      .get(`/api/podcasts/${libraryItemId}/clear-queue`)
      // Legacy cleared a misspelt field here; the banner clears on `episode_download_queue_cleared`.
      .then(() => toast.success(strings.ToastEpisodeDownloadQueueClearSuccess))
      .catch((error: unknown) => {
        console.error('Failed to clear queue', error)
        toast.error(strings.ToastEpisodeDownloadQueueClearFailed)
      })
  }

  const findEpisodesClick = async () => {
    const feedUrl = podcast?.media.metadata.feedUrl
    if (!feedUrl) {
      toast.error(strings.ToastNoRSSFeed)
      return
    }
    setFetchingRSSFeed(true)
    const payload = await api.post<PodcastFeedResponse>('/api/podcasts/feed', { rssFeed: feedUrl }).catch((error: unknown) => {
      console.error('Failed to get feed', error)
      toast.error(strings.ToastPodcastGetFeedFailed)
      return null
    })
    setFetchingRSSFeed(false)
    if (!payload) return
    console.log('Podcast feed', payload)
    const podcastfeed = payload.podcast
    if (!podcastfeed.episodes?.length) {
      toast.info(strings.ToastPodcastNoEpisodesInFeed)
      return
    }
    setPodcastFeedEpisodes(podcastfeed.episodes)
    setShowPodcastEpisodeFeed(true)
  }

  const showEditCover = () => {
    const ui = useUiStore.getState()
    ui.setBookshelfBookIds([])
    ui.openGlobalModal({ kind: 'editItem', libraryItem, tab: 'cover' })
  }

  const editClick = () => {
    const ui = useUiStore.getState()
    ui.setBookshelfBookIds([])
    ui.openGlobalModal({ kind: 'editItem', libraryItem })
  }

  const toggleFinished = (confirmed = false) => {
    if (!userIsFinished && progressPercent > 0 && !confirmed) {
      useUiStore.getState().showConfirm({
        message: supplant(strings.MessageConfirmMarkItemFinished, [title]),
        callback: (ok) => {
          if (ok) toggleFinished(true)
        },
        type: 'yesNo'
      })
      return
    }
    const isFinished = !userIsFinished
    setIsProcessingReadUpdate(true)
    api
      .patch(`/api/me/progress/${libraryItemId}`, { isFinished })
      .then(() => setIsProcessingReadUpdate(false))
      .catch((error: unknown) => {
        console.error('Failed', error)
        setIsProcessingReadUpdate(false)
        toast.error(isFinished ? strings.ToastItemMarkedAsFinishedFailed : strings.ToastItemMarkedAsNotFinishedFailed)
      })
  }

  const clearProgressClick = () => {
    const progress = userMediaProgress
    if (!progress) return
    useUiStore.getState().showConfirm({
      message: strings.MessageConfirmResetProgress,
      callback: (confirmed) => {
        if (!confirmed) return
        setResettingProgress(true)
        api
          .delete(`/api/me/progress/${progress.id}`)
          .then(() => console.log('Progress reset complete'))
          .catch((error: unknown) => console.error('Progress reset failed', error))
          .finally(() => setResettingProgress(false))
      },
      type: 'yesNo'
    })
  }

  const clickRSSFeed = () => {
    // The frozen `RssFeedEntity.type` lists 'libraryItem'; the legacy route segment is 'item' (report: frozen type fix).
    const entity = { id: libraryItemId, name: title, type: 'item', feed: rssFeed, hasEpisodesWithoutPubDate: podcastEpisodes.some((ep) => !ep.pubDate) } as unknown as RssFeedEntity
    useUiStore.getState().openGlobalModal({ kind: 'rssFeed', entity })
  }

  const queueBtnClick = () => {
    const player = usePlayerStore.getState()
    if (isQueued) player.removeItemFromQueue({ libraryItemId, episodeId: null })
    else player.addItemToQueue(bookQueueItem())
  }

  // Legacy compatibility: a plain link download cannot send a header, so the token goes in the query (PORTING.md Task 5 ledger).
  const downloadLibraryItem = () => downloadFile(apiUrl(`/api/items/${libraryItemId}/download?token=${session.getState().accessToken}`))

  const deleteLibraryItem = () => {
    useUiStore.getState().showConfirm({
      message: strings.MessageConfirmDeleteLibraryItem,
      checkboxLabel: strings.LabelDeleteFromFileSystemCheckbox,
      yesButtonText: strings.ButtonDelete,
      yesButtonColor: 'error',
      checkboxDefaultValue: !Number(localStorage.getItem('softDeleteDefault') || 0),
      callback: (confirmed, hardDelete) => {
        if (!confirmed) return
        localStorage.setItem('softDeleteDefault', hardDelete ? '0' : '1')
        api
          .delete(`/api/items/${libraryItemId}`, { query: { hard: hardDelete ? 1 : 0 } })
          .then(() => {
            toast.success(strings.ToastItemDeletedSuccess)
            void navigate({ to: `/library/${libraryId}`, replace: true })
          })
          .catch((error: unknown) => {
            console.error('Failed to delete item', error)
            // Legacy names a string key that does not exist, so the error toast is empty.
            toast.error('')
          })
      },
      type: 'yesNo'
    })
  }

  const sendToDevice = (deviceName: string) => {
    if (!ebookFile) return
    useUiStore.getState().showConfirm({
      message: supplant(strings.MessageConfirmSendEbookToDevice, [ebookFile.ebookFormat, title, deviceName]),
      callback: (confirmed) => {
        if (!confirmed) return
        api
          .post('/api/emails/send-ebook-to-device', { libraryItemId, deviceName })
          .then(() => toast.success(supplant(strings.ToastSendEbookToDeviceSuccess, [deviceName])))
          .catch((error: unknown) => {
            console.error('Failed to send ebook to device', error)
            toast.error(strings.ToastSendEbookToDeviceFailed)
          })
      },
      type: 'yesNo'
    })
  }

  const contextMenuItems: ContextMenuItem[] = []
  if (isBook && userCanUpdate) contextMenuItems.push({ text: strings.LabelCollections, action: 'collections' })
  if (!isPodcast && tracks.length) contextMenuItems.push({ text: strings.LabelYourPlaylists, action: 'playlists' })
  if (bookmarks.length) contextMenuItems.push({ text: strings.LabelYourBookmarks, action: 'bookmarks' })
  if (showRssFeedBtn) contextMenuItems.push({ text: strings.LabelOpenRSSFeed, action: 'rss-feeds' })
  if (userCanDownload) contextMenuItems.push({ text: strings.LabelDownload, action: 'download' })
  if (ebookFile && ereaderDevices.length) contextMenuItems.push({ text: strings.LabelSendEbookToDevice, subitems: ereaderDevices.map((d) => ({ text: d.name, action: 'sendToDevice', data: d.name })) })
  if (userIsAdminOrUp && !isPodcast && tracks.length) contextMenuItems.push({ text: strings.LabelShare, action: 'share' })
  if (userCanDelete) contextMenuItems.push({ text: strings.ButtonDelete, action: 'delete' })

  const contextMenuAction = ({ action, data }: { action: string; data?: unknown }) => {
    const ui = useUiStore.getState()
    if (action === 'collections') ui.openGlobalModal({ kind: 'collections', libraryItem })
    else if (action === 'playlists') ui.openGlobalModal({ kind: 'playlists', items: [{ libraryItem }] })
    else if (action === 'bookmarks') setShowBookmarksModal(true)
    else if (action === 'rss-feeds') clickRSSFeed()
    else if (action === 'download') downloadLibraryItem()
    else if (action === 'delete') deleteLibraryItem()
    else if (action === 'sendToDevice') sendToDevice(String(data))
    else if (action === 'share') ui.openGlobalModal({ kind: 'share', libraryItem, share: mediaItemShare })
  }

  return (
    <div id="page-wrapper" className={cn('bg-bg page overflow-hidden', streamLibraryItem && 'streaming')}>
      <div id="item-page-wrapper" className="w-full h-full overflow-y-auto px-2 py-6 lg:p-8">
        <div className="flex flex-col lg:flex-row max-w-6xl mx-auto">
          <div className="w-full flex justify-center lg:block lg:w-52" style={{ minWidth: '208px' }}>
            <div className="relative group" style={{ height: 'fit-content' }}>
              <BookCover className="relative group-hover:brightness-75 transition cursor-pointer" expandOnClick libraryItem={libraryItem} width={bookCoverWidth} bookCoverAspectRatio={bookCoverAspectRatio} />

              {/* Item Progress Bar */}
              {!isPodcast && <div className={cn('absolute bottom-0 left-0 h-1.5 shadow-xs z-10', userIsFinished ? 'bg-success' : 'bg-yellow-400')} style={{ width: 208 * progressPercent + 'px' }} />}

              {/* Item Cover Overlay */}
              <div className="absolute top-0 left-0 w-full h-full z-10 opacity-0 group-hover:opacity-100 pointer-events-none">
                <div className="h-full flex items-center justify-center pointer-events-none" style={showPlayButton && !isStreaming ? undefined : { display: 'none' }}>
                  <button
                    className="hover:text-white text-gray-200 hover:scale-110 transform duration-200 pointer-events-auto cursor-pointer"
                    aria-label={strings.ButtonPlay}
                    onClick={(e) => {
                      e.stopPropagation()
                      e.preventDefault()
                      playItem()
                    }}
                  >
                    <span className="material-symbols fill text-4xl">play_arrow</span>
                  </button>
                </div>

                <button className="absolute bottom-2.5 right-2.5 z-10 material-symbols text-lg cursor-pointer text-white/75 hover:text-white/100 hover:scale-110 transform duration-200 pointer-events-auto" aria-label={strings.ButtonEdit} onClick={showEditCover}>
                  edit
                </button>
              </div>
            </div>
          </div>
          <div className="grow px-2 py-6 lg:py-0 md:px-10">
            <div className="flex justify-center">
              <div className="mb-4">
                <h1 className="text-2xl md:text-3xl font-semibold">
                  <div className="flex items-center">
                    {title}
                    {isExplicit && <ExplicitIndicator />}
                    {isAbridged && <AbridgedIndicator />}
                  </div>
                </h1>

                {bookSubtitle && <p className="text-gray-200 text-xl md:text-2xl">{bookSubtitle}</p>}

                {seriesList.map((series, index) => (
                  <Fragment key={series.id}>
                    <Link to="/library/$library/series/{-$id}" params={{ library: libraryId, id: series.id }} className="hover:underline font-sans text-gray-300 text-lg leading-7">
                      {series.text}
                    </Link>
                    {index < seriesList.length - 1 && <span>, </span>}
                  </Fragment>
                ))}

                {isPodcast ? (
                  <p className="mb-2 mt-0.5 text-gray-200 text-lg md:text-xl">{supplant(strings.LabelByAuthor, [podcastAuthor])}</p>
                ) : authors.length ? (
                  <p className="mb-2 mt-0.5 text-gray-200 text-lg md:text-xl max-w-[calc(100vw-2rem)] overflow-hidden text-ellipsis">
                    {supplant(strings.LabelByAuthor, [''])}
                    {authors.map((author, index) => (
                      <Link key={index} to="/author/$id" params={{ id: author.id }} className="hover:underline">
                        {author.name}
                        {index < authors.length - 1 && <span>,&nbsp;</span>}
                      </Link>
                    ))}
                  </p>
                ) : (
                  <p className="mb-2 mt-0.5 text-gray-200 text-xl">by Unknown</p>
                )}

                <LibraryItemDetails libraryItem={libraryItem} />
              </div>
              <div className="hidden md:block grow" />
            </div>

            {/* Podcast episode downloads queue */}
            {episodeDownloadsQueued.length > 0 && (
              <div className="px-4 py-2 mt-4 bg-info/40 text-sm font-semibold rounded-md text-gray-100 relative max-w-max mx-auto md:mx-0">
                <div className="flex items-center">
                  <p className="text-sm py-1">{supplant(strings.MessageEpisodesQueuedForDownload, [episodeDownloadsQueued.length])}</p>

                  {userIsAdminOrUp && (
                    <span className="material-symbols hover:text-error text-xl ml-3 cursor-pointer" onClick={clearDownloadQueue}>
                      close
                    </span>
                  )}
                </div>
              </div>
            )}

            {/* Podcast episodes currently downloading */}
            {episodesDownloading.length > 0 && (
              <div className="px-4 py-2 mt-4 bg-success/20 text-sm font-semibold rounded-md text-gray-100 relative max-w-max mx-auto md:mx-0">
                {episodesDownloading.map((episode) => (
                  <div key={episode.id} className="flex items-center">
                    <LoadingSpinner />
                    <p className="text-sm py-1 pl-4">
                      {strings.MessageDownloadingEpisode} &quot;{episode.episodeDisplayTitle}&quot;
                    </p>
                  </div>
                ))}
              </div>
            )}

            {/* Progress */}
            {!isPodcast && progressPercent > 0 && (
              <div className={cn('px-4 py-2 mt-4 bg-primary text-sm font-semibold rounded-md text-gray-100 relative max-w-max mx-auto md:mx-0', resettingProgress && 'opacity-25')}>
                {progressPercent < 1 ? (
                  <p className="leading-6">
                    {strings.LabelYourProgress}: {Math.round(progressPercent * 100)}%
                  </p>
                ) : (
                  <p className="text-xs">
                    {strings.LabelFinished} {formatDate(userProgressFinishedAt, dateFormat)}
                  </p>
                )}
                {progressPercent < 1 && !useEBookProgress && <p className="text-gray-200 text-xs">{supplant(strings.LabelTimeRemaining, [elapsedPretty(userTimeRemaining)])}</p>}
                <p className="text-gray-400 text-xs pt-1">
                  {strings.LabelStarted} {formatDate(userProgressStartedAt, dateFormat)}
                </p>

                {!resettingProgress && (
                  <div
                    className="absolute -top-1.5 -right-1.5 p-1 w-5 h-5 rounded-full bg-bg hover:bg-error border border-primary flex items-center justify-center cursor-pointer"
                    onClick={(e) => {
                      e.stopPropagation()
                      clearProgressClick()
                    }}
                  >
                    <span className="material-symbols text-sm">&#xe5cd;</span>
                  </div>
                )}
              </div>
            )}

            {/* Icon buttons */}
            <div className="flex items-center justify-center md:justify-start pt-4">
              {showPlayButton ? (
                <Btn disabled={isStreaming} color="bg-success" paddingX={4} small className="flex items-center h-9 mr-2" onClick={() => playItem()}>
                  <span className="material-symbols fill text-2xl -ml-2 pr-1 text-white" style={isStreaming ? { display: 'none' } : undefined}>
                    &#xe037;
                  </span>
                  {isStreaming ? strings.ButtonPlaying : strings.ButtonPlay}
                </Btn>
              ) : (
                (isMissing || isInvalid) && (
                  <Btn color="bg-error" paddingX={4} small className="flex items-center h-9 mr-2">
                    <span className="material-symbols text-2xl -ml-2 pr-1 text-white">error</span>
                    {isMissing ? strings.LabelMissing : strings.LabelIncomplete}
                  </Btn>
                )
              )}

              {ebookFile && (
                <Btn color="bg-info" paddingX={4} small className="flex items-center h-9 mr-2" onClick={() => useUiStore.getState().openReader({ libraryItem, keepProgress: true, fileId: null })}>
                  <span className="material-symbols text-2xl -ml-2 pr-2 text-white" aria-hidden="true">
                    auto_stories
                  </span>
                  {strings.ButtonRead}
                </Btn>
              )}

              {showQueueBtn && (
                <Tooltip text={isQueued ? strings.ButtonQueueRemoveItem : strings.ButtonQueueAddItem} direction="top">
                  <IconBtn icon={isQueued ? 'playlist_add_check' : 'playlist_play'} bgColor={isQueued ? 'bg-primary' : 'bg-success/60'} className={cn('mx-0.5', isQueued && 'text-success')} onClick={queueBtnClick} />
                </Tooltip>
              )}

              {userCanUpdate && (
                <Tooltip text={strings.LabelEdit} direction="top">
                  <IconBtn icon={''} outlined className="mx-0.5" ariaLabel={strings.LabelEdit} onClick={editClick} />
                </Tooltip>
              )}

              {!isPodcast && (
                <Tooltip text={userIsFinished ? strings.MessageMarkAsNotFinished : strings.MessageMarkAsFinished} direction="top">
                  <ReadIconBtn disabled={isProcessingReadUpdate} isRead={userIsFinished} className="mx-0.5" onClick={() => toggleFinished()} />
                </Tooltip>
              )}

              {/* Only admin or root user can download new episodes */}
              {isPodcast && userIsAdminOrUp && (
                <Tooltip text={strings.LabelFindEpisodes} direction="top">
                  <IconBtn icon="search" className="mx-0.5" ariaLabel={strings.LabelFindEpisodes} loading={fetchingRSSFeed} outlined onClick={() => void findEpisodesClick()} />
                </Tooltip>
              )}

              {contextMenuItems.length > 0 && (
                <ContextMenuDropdown
                  items={contextMenuItems}
                  menuWidth={148}
                  onAction={contextMenuAction}
                  trigger={({ showMenu, disabled }) => (
                    <button type="button" disabled={disabled} className="mx-0.5 icon-btn bg-primary border border-gray-600 w-9 h-9 rounded-md flex items-center justify-center relative" aria-haspopup="listbox" aria-expanded={showMenu} aria-label={strings.LabelMore}>
                      <span className="material-symbols text-2xl">&#xe5d3;</span>
                    </button>
                  )}
                />
              )}
            </div>

            <div className="my-4 w-full">
              {/* User HTML (description), rendered as legacy did (v-html) */}
              <div ref={descriptionRef} id="item-description" dir="auto" role="paragraph" className={cn('default-style less-spacing text-base text-gray-100 whitespace-pre-line mb-1', showFullDescription && 'show-full')} dangerouslySetInnerHTML={{ __html: description }} />

              {isDescriptionClamped && (
                <button className="py-0.5 flex items-center text-slate-300 hover:text-white" onClick={() => setShowFullDescription(!showFullDescription)}>
                  {showFullDescription ? strings.ButtonReadLess : strings.ButtonReadMore} <span className="material-symbols text-xl pl-1">{showFullDescription ? 'expand_less' : ''}</span>
                </button>
              )}
            </div>

            {chapters.length > 0 && <ChaptersTable libraryItem={libraryItem} className="mt-6" />}

            {tracks.length > 0 && <TracksTable title={strings.LabelStatsAudioTracks} tracks={tracksWithAudioFile} isFile={libraryItem.isFile} libraryItemId={libraryItemId} className="mt-6" />}

            {podcast && <LazyEpisodesTable ref={episodesTableRef} libraryItem={podcast} />}

            {ebookFiles.length > 0 && <EbookFilesTable libraryItem={libraryItem} className="mt-6" />}

            {libraryFiles.length > 0 && <LibraryFilesTable libraryItem={libraryItem} className="mt-6" />}
          </div>
        </div>
      </div>

      <EpisodeFeed open={showPodcastEpisodeFeed} onOpenChange={setShowPodcastEpisodeFeed} libraryItem={libraryItem} episodes={podcastFeedEpisodes} downloadQueue={episodeDownloadsQueued} episodesDownloading={episodesDownloading} />
      <BookmarksModal open={showBookmarksModal} onOpenChange={setShowBookmarksModal} bookmarks={bookmarks} playbackRate={1} libraryItemId={libraryItemId} hideCreate onSelect={selectBookmark} />
    </div>
  )
}
