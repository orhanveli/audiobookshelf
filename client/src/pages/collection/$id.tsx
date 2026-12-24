import { useQuery } from '@tanstack/react-query'
import { useNavigate, useParams } from '@tanstack/react-router'
import { useState } from 'react'
import { collectionQuery } from '@/api/collections'
import { queryClient } from '@/api/query-client'
import { useBookCoverAspectRatio } from '@/api/libraries'
import type { ExpandedCollection } from '@/api/types/collections'
import type { RssFeed } from '@/api/types/misc'
import { CollectionCover } from '@/components/covers/CollectionCover'
import { CollectionBooksTable } from '@/components/tables/CollectionBooksTable'
import { Btn } from '@/components/ui/Btn'
import { ContextMenuDropdown, type ContextMenuItem } from '@/components/ui/ContextMenuDropdown'
import { IconBtn } from '@/components/ui/IconBtn'
import { LoadingIndicator } from '@/components/ui/LoadingIndicator'
import { Tooltip } from '@/components/ui/Tooltip'
import { bus } from '@/lib/bus'
import { cn } from '@/lib/cn'
import { ApiError, api } from '@/lib/http'
import { supplant, useStrings } from '@/lib/i18n'
import { getMediaProgress, isAdminOrUp, userCan } from '@/lib/permissions'
import { useSocketEvent } from '@/lib/socket'
import { toast } from '@/lib/toast'
import { useLibraryStore } from '@/stores/library'
import { usePlayerStore, type QueueItem } from '@/stores/player'
import { session, useSession } from '@/stores/session'
import { useUiStore } from '@/stores/ui'

/** Legacy `pages/collection/_id.vue`. The route loaded the collection; this reads it from the Query cache. */
export function Page() {
  const { id } = useParams({ from: '/_authed/collection/$id' })
  const { data } = useQuery({ ...collectionQuery(id), enabled: false })
  // Legacy asyncData re-created the page per collection.
  return <CollectionPage key={id} collectionId={id} initialRssFeed={data?.rssFeed ?? null} collection={data} />
}

function CollectionPage({ collectionId, initialRssFeed, collection }: { collectionId: string; initialRssFeed: RssFeed | null; collection: ExpandedCollection | undefined }) {
  const strings = useStrings()
  const navigate = useNavigate()
  const user = useSession((s) => s.user)
  const bookCoverAspectRatio = useBookCoverAspectRatio()
  const streamLibraryItem = usePlayerStore((s) => s.streamLibraryItem)
  const [rssFeed, setRssFeed] = useState<RssFeed | null>(initialRssFeed)
  const [processing, setProcessing] = useState(false)

  // Legacy read the collection from `libraries.collections`, which the layout's collection_* handlers kept current.
  useSocketEvent('collection_updated', (updated) => {
    if (updated.id !== collectionId || updated.libraryId !== useLibraryStore.getState().currentLibraryId) return
    queryClient.setQueryData<ExpandedCollection>(collectionQuery(collectionId).queryKey, updated as unknown as ExpandedCollection)
  })
  useSocketEvent('rss_feed_open', (data) => {
    if (data.entityId === collectionId) setRssFeed(data)
  })
  useSocketEvent('rss_feed_closed', (data) => {
    if (data.entityId === collectionId) setRssFeed(null)
  })

  const bookItems = collection?.books || []
  const collectionName = collection?.name || ''
  const description = collection?.description || ''
  const playableBooks = bookItems.filter((book) => !book.isMissing && !book.isInvalid && book.media.tracks?.length)
  const streaming = playableBooks.some((b) => b.id === streamLibraryItem?.id)
  const userCanDelete = userCan(user, 'delete')

  const contextMenuItems: ContextMenuItem[] = [{ text: strings.MessagePlaylistCreateFromCollection, action: 'create-playlist' }]
  if (isAdminOrUp(user) || rssFeed) contextMenuItems.push({ text: strings.LabelOpenRSSFeed, action: 'open-rss-feed' })
  if (userCanDelete) contextMenuItems.push({ text: strings.ButtonDelete, action: 'delete' })

  const showRSSFeedModal = () => useUiStore.getState().openGlobalModal({ kind: 'rssFeed', entity: { id: collectionId, name: collectionName, type: 'collection', feed: rssFeed } })

  const createPlaylistFromCollection = () => {
    setProcessing(true)
    api
      .post<{ id: string } | null>(`/api/playlists/collection/${collectionId}`)
      .then((playlist) => {
        if (playlist) {
          toast.success(strings.ToastPlaylistCreateSuccess)
          void navigate({ to: '/playlist/$id', params: { id: playlist.id } })
        }
      })
      .catch((error: unknown) => {
        const errMsg = error instanceof ApiError && typeof error.data === 'string' ? error.data : ''
        toast.error(errMsg || strings.ToastPlaylistCreateFailed)
      })
      .finally(() => setProcessing(false))
  }

  const deleteCollection = () => {
    setProcessing(true)
    api
      .delete(`/api/collections/${collectionId}`)
      .then(() => toast.success(strings.ToastCollectionRemoveSuccess))
      .catch((error: unknown) => {
        console.error('Failed to remove collection', error)
        // Legacy `$strings.ToastCollectionRemoveFailed` is not a string key: an empty error toast (ledger).
        toast.error('')
      })
      .finally(() => setProcessing(false))
  }

  const removeClick = () => {
    useUiStore.getState().showConfirm({
      message: supplant(strings.MessageConfirmRemoveCollection, [collectionName]),
      callback: (confirmed) => {
        if (confirmed) deleteCollection()
      },
      type: 'yesNo'
    })
  }

  const contextMenuAction = ({ action }: { action: string }) => {
    if (action === 'delete') removeClick()
    else if (action === 'create-playlist') createPlaylistFromCollection()
    else if (action === 'open-rss-feed') showRSSFeedModal()
  }

  const clickPlay = () => {
    // Collection queue starts at the first unfinished book; all finished queues the whole collection.
    const user = session.getState().user
    const itemsWithProgress = playableBooks.map((item) => ({ item, progress: getMediaProgress(user, item.id) }))
    const hasUnfinishedItems = itemsWithProgress.some((i) => !i.progress || !i.progress.isFinished)
    if (!hasUnfinishedItems) console.warn('All items in collection are finished - starting at first item')
    const queueItems: QueueItem[] = []
    for (const { item: libraryItem, progress } of itemsWithProgress) {
      if (!hasUnfinishedItems || !progress || !progress.isFinished) {
        const metadata = libraryItem.media.metadata
        queueItems.push({ libraryItemId: libraryItem.id, libraryId: libraryItem.libraryId, episodeId: null, title: metadata.title as string, subtitle: metadata.authors.map((au) => au.name).join(', '), caption: '', duration: libraryItem.media.duration || null, coverPath: libraryItem.media.coverPath || null })
      }
    }
    bus.emit('play-item', { libraryItemId: queueItems[0].libraryItemId, queueItems })
  }

  return (
    <div id="page-wrapper" className={cn('bg-bg page overflow-hidden', streamLibraryItem && 'streaming')}>
      <div className="w-full h-full overflow-y-auto px-2 py-6 md:p-8">
        <div className="flex flex-col sm:flex-row max-w-6xl mx-auto">
          <div className="w-full flex justify-center md:block sm:w-32 md:w-52" style={{ minWidth: '240px' }}>
            <div className="relative" style={{ height: 'fit-content' }}>
              <CollectionCover bookItems={bookItems} width={240} height={120 * bookCoverAspectRatio} bookCoverAspectRatio={bookCoverAspectRatio} />
            </div>
          </div>
          <div className="grow px-2 py-6 md:py-0 md:px-10">
            <div className="flex items-end flex-row flex-wrap md:flex-nowrap">
              <h1 className="text-2xl md:text-3xl font-sans w-full md:w-fit mb-4 md:mb-0">{collectionName}</h1>
              <div className="grow" />

              {playableBooks.length > 0 && (
                <Btn disabled={streaming} color="bg-success" paddingX={4} small className="flex items-center h-9 mr-2" onClick={clickPlay}>
                  <span className="material-symbols fill text-2xl -ml-2 pr-1 text-white" style={streaming ? { display: 'none' } : undefined}>
                    play_arrow
                  </span>
                  {streaming ? strings.ButtonPlaying : strings.ButtonPlayAll}
                </Btn>
              )}

              {rssFeed && (
                <Tooltip html text={strings.LabelOpenRSSFeed} direction="top">
                  <IconBtn icon="rss_feed" className="mx-0.5" bgColor="bg-success" outlined ariaLabel={strings.LabelOpenRSSFeed} onClick={showRSSFeedModal} />
                </Tooltip>
              )}

              <button
                type="button"
                aria-label={strings.LabelEdit}
                className="h-9 w-9 flex items-center justify-center shadow-xs pl-3 pr-3 text-left focus:outline-hidden cursor-pointer text-gray-100 hover:text-gray-200 rounded-full hover:bg-white/5 mx-px"
                onClick={(e) => {
                  e.stopPropagation()
                  e.preventDefault()
                  if (collection) useUiStore.getState().openGlobalModal({ kind: 'editCollection', collection })
                }}
              >
                <span className="material-symbols text-xl">edit</span>
              </button>

              <ContextMenuDropdown items={contextMenuItems} className="mx-px" onAction={contextMenuAction} />
            </div>

            <div className="my-8 max-w-2xl">
              <p className="text-base text-gray-100">{description}</p>
            </div>

            <CollectionBooksTable books={bookItems} collectionId={collectionId} />
          </div>
        </div>
      </div>
      <div className="absolute top-0 left-0 w-full h-full z-10 bg-black/40 flex items-center justify-center" style={processing ? undefined : { display: 'none' }}>
        <LoadingIndicator />
      </div>
    </div>
  )
}
