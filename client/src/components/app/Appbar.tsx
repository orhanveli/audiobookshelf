import { Link, useNavigate } from '@tanstack/react-router'
import { useCurrentLibrary } from '@/api/libraries'
import type { LibraryItem } from '@/api/types/library-item'
import { routerBasePath } from '@/config'
import { bus } from '@/lib/bus'
import { downloadFile } from '@/lib/download'
import { ApiError, api, apiUrl } from '@/lib/http'
import { supplant, useStrings } from '@/lib/i18n'
import { isAdminOrUp, userCan } from '@/lib/permissions'
import { toast } from '@/lib/toast'
import { useLibraryStore } from '@/stores/library'
import { usePlayerStore, type QueueItem } from '@/stores/player'
import { session, useSession } from '@/stores/session'
import { useUiStore } from '@/stores/ui'
import { GlobalSearch } from '../controls/GlobalSearch'
import { ContextMenuDropdown, type ContextMenuItem } from '../ui/ContextMenuDropdown'
import { Btn } from '../ui/Btn'
import { IconBtn } from '../ui/IconBtn'
import { LibrariesDropdown } from '../ui/LibrariesDropdown'
import { ReadIconBtn } from '../ui/ReadIconBtn'
import { Tooltip } from '../ui/Tooltip'
import { NotificationWidget } from '../widgets/NotificationWidget'
import './Appbar.css'

const errorText = (error: unknown, fallback: string) => (error instanceof ApiError && typeof error.data === 'string' && error.data) || fallback

/** Legacy `app/Appbar.vue`: logo, library switcher, search, tasks, links, user button, and the batch-selection bar over it. */
export function Appbar() {
  const strings = useStrings()
  const navigate = useNavigate()
  const currentLibrary = useCurrentLibrary()
  const user = useSession((s) => s.user)
  const selectedMediaItems = useUiStore((s) => s.selectedMediaItems)
  const processingBatch = useUiStore((s) => s.processingBatch)
  const isChromecastInitialized = usePlayerStore((s) => s.chromecastInitialized)

  const userIsAdminOrUp = isAdminOrUp(user)
  const userCanUpdate = userCan(user, 'update')
  const userCanDelete = userCan(user, 'delete')
  const userCanUpload = userCan(user, 'upload')
  const isPodcastLibrary = currentLibrary?.mediaType === 'podcast'
  const isBookLibrary = currentLibrary?.mediaType === 'book'
  const isHttps = location.protocol === 'https:' || import.meta.env.DEV
  const numMediaItemsSelected = selectedMediaItems.length
  const selectedMediaItemsArePlayable = !selectedMediaItems.some((i) => !i.hasTracks)
  const userMediaProgress = user?.mediaProgress || []
  // Finished when no selected item is unfinished
  const selectedIsFinished = !selectedMediaItems.find((item) => {
    const itemProgress = userMediaProgress.find((lip) => lip.libraryItemId === item.id)
    return !itemProgress || !itemProgress.isFinished
  })
  const ids = () => useUiStore.getState().selectedMediaItems.map((i) => i.id)
  const { setProcessingBatch, resetSelectedMediaItems, showConfirm, openGlobalModal } = useUiStore.getState()

  const contextMenuItems: ContextMenuItem[] = []
  if (userIsAdminOrUp) {
    contextMenuItems.push({ text: strings.ButtonQuickMatch, action: 'quick-match' })
    if (!isPodcastLibrary && selectedMediaItemsArePlayable) contextMenuItems.push({ text: strings.ButtonQuickEmbedMetadata, action: 'quick-embed' })
    contextMenuItems.push({ text: strings.ButtonReScan, action: 'rescan' })
    // The limit keeps the download URL (36-char ids) under 2000 characters.
    if (selectedMediaItems.length <= 40) contextMenuItems.push({ text: strings.LabelDownload, action: 'download' })
  }

  const cancelSelectionMode = () => {
    if (useUiStore.getState().processingBatch) return
    resetSelectedMediaItems()
  }

  const requestBatchQuickEmbed = () =>
    showConfirm({
      message: strings.MessageConfirmQuickEmbed,
      allowHtml: true,
      type: 'yesNo',
      callback: (confirmed) => {
        if (!confirmed) return
        api
          .post('/api/tools/batch/embed-metadata', { libraryItemIds: ids() })
          .then(() => {
            console.log('Audio metadata embed started')
            cancelSelectionMode()
          })
          .catch((error) => {
            console.error('Audio metadata embed failed', error)
            toast.error(errorText(error, 'Failed to embed metadata'))
          })
      }
    })

  const batchRescan = () =>
    showConfirm({
      message: supplant(strings.MessageConfirmReScanLibraryItems, [selectedMediaItems.length]),
      type: 'yesNo',
      callback: (confirmed) => {
        if (!confirmed) return
        api
          .post('/api/items/batch/scan', { libraryItemIds: ids() })
          .then(() => {
            console.log('Batch Re-Scan started')
            cancelSelectionMode()
          })
          .catch((error) => {
            console.error('Batch Re-Scan failed', error)
            toast.error(errorText(error, 'Failed to batch re-scan'))
          })
      }
    })

  // Legacy compatibility: the download endpoint takes the token in the query (PORTING.md credential-in-URL table).
  const batchDownload = () => {
    const libraryItemIds = ids()
    console.log('Downloading library items', libraryItemIds)
    downloadFile(apiUrl(`/api/libraries/${useLibraryStore.getState().currentLibraryId}/download?token=${session.getState().accessToken}&ids=${libraryItemIds.join(',')}`))
  }

  const contextMenuAction = ({ action }: { action: string }) => {
    if (action === 'quick-embed') requestBatchQuickEmbed()
    else if (action === 'quick-match') openGlobalModal({ kind: 'batchQuickMatch' })
    else if (action === 'rescan') batchRescan()
    else if (action === 'download') batchDownload()
  }

  const playSelectedItems = async () => {
    setProcessingBatch(true)
    const libraryItems = await api
      .post<{ libraryItems: LibraryItem[] }>('/api/items/batch/get', { libraryItemIds: ids() })
      .then((res) => res.libraryItems)
      .catch((error) => {
        const errorMsg = errorText(error, 'Failed to get items')
        console.error(errorMsg, error)
        toast.error(errorMsg)
        return [] as LibraryItem[]
      })
    if (!libraryItems.length) {
      setProcessingBatch(false)
      return
    }
    const queueItems: QueueItem[] = libraryItems.map((item) => ({
      libraryItemId: item.id,
      libraryId: item.libraryId,
      episodeId: null,
      title: item.media.metadata.title ?? '',
      subtitle: item.mediaType === 'book' ? item.media.metadata.authors.map((au) => au.name).join(', ') : '',
      caption: '',
      duration: (item.mediaType === 'book' && item.media.duration) || null,
      coverPath: item.media.coverPath || null
    }))
    bus.emit('play-item', { libraryItemId: queueItems[0].libraryItemId, queueItems })
    setProcessingBatch(false)
    resetSelectedMediaItems()
  }

  const toggleBatchRead = () => {
    setProcessingBatch(true)
    const newIsFinished = !selectedIsFinished
    const updateProgressPayloads = ids().map((libraryItemId) => ({ libraryItemId, isFinished: newIsFinished }))
    api
      .patch('/api/me/progress/batch/update', updateProgressPayloads)
      .then(() => {
        toast.success(strings.ToastBatchUpdateSuccess)
        setProcessingBatch(false)
        resetSelectedMediaItems()
      })
      .catch((error) => {
        toast.error(strings.ToastBatchUpdateFailed)
        console.error('Failed to batch update read/not read', error)
        setProcessingBatch(false)
      })
  }

  const batchDeleteClick = () =>
    showConfirm({
      message: supplant(strings.MessageConfirmDeleteLibraryItems, [numMediaItemsSelected]),
      checkboxLabel: strings.LabelDeleteFromFileSystemCheckbox,
      yesButtonText: strings.ButtonDelete,
      yesButtonColor: 'error',
      checkboxDefaultValue: !Number(localStorage.getItem('softDeleteDefault') || 0),
      type: 'yesNo',
      callback: (confirmed, hardDelete) => {
        if (!confirmed) return
        localStorage.setItem('softDeleteDefault', hardDelete ? '0' : '1')
        setProcessingBatch(true)
        api
          .post('/api/items/batch/delete', { libraryItemIds: ids() }, { query: { hard: hardDelete ? 1 : 0 } })
          .then(() => {
            toast.success(strings.ToastBatchDeleteSuccess)
            resetSelectedMediaItems()
          })
          .catch((error) => {
            console.error('Batch delete failed', error)
            toast.error(strings.ToastBatchDeleteFailed)
          })
          .finally(() => setProcessingBatch(false))
      }
    })

  return (
    <div className="w-full h-16 bg-primary relative">
      <div id="appbar" role="toolbar" aria-label="Appbar" className="absolute top-0 bottom-0 left-0 w-full h-full px-2 md:px-6 py-1 z-60">
        <div className="flex h-full items-center">
          <Link to="/">
            <img src={`${routerBasePath}/icon.svg`} alt={strings.ButtonHome} className="w-8 min-w-8 h-8 mr-2 sm:w-10 sm:min-w-10 sm:h-10 sm:mr-4" />
          </Link>

          <Link to="/">
            <h1 className="text-xl mr-6 hidden lg:block hover:underline">audiobookshelf</h1>
          </Link>

          <LibrariesDropdown className="mr-2" />

          {currentLibrary && <GlobalSearch className="mr-1 sm:mr-0" />}
          <div className="grow" />

          {isChromecastInitialized && !isHttps && (
            <Tooltip direction="bottom" text="Casting requires a secure connection" className="flex items-center">
              <span className="material-symbols text-2xl text-warning/50"> cast </span>
            </Tooltip>
          )}
          {isChromecastInitialized && (
            <div className="w-6 min-w-6 h-6 ml-2 mr-1 sm:mx-2 cursor-pointer">
              <google-cast-launcher></google-cast-launcher>
            </div>
          )}

          <NotificationWidget className="hidden md:block" />

          {currentLibrary && (
            <Link to="/config/stats" className="hover:text-gray-200 cursor-pointer w-8 h-8 hidden sm:flex items-center justify-center mx-1">
              <Tooltip text={strings.HeaderYourStats} direction="bottom" className="flex items-center">
                <span className="material-symbols text-2xl" aria-label="User Stats" role="button">
                  &#xe01d;
                </span>
              </Tooltip>
            </Link>
          )}

          {userCanUpload && currentLibrary && (
            <Link to="/upload" className="hover:text-gray-200 cursor-pointer w-8 h-8 flex items-center justify-center mx-1">
              <Tooltip text={strings.ButtonUpload} direction="bottom" className="flex items-center">
                <span className="material-symbols text-2xl" aria-label="Upload Media" role="button">
                  &#xf09b;
                </span>
              </Tooltip>
            </Link>
          )}

          {userIsAdminOrUp && (
            <Link to="/config" className="hover:text-gray-200 cursor-pointer w-8 h-8 flex items-center justify-center mx-1">
              <Tooltip text={strings.HeaderSettings} direction="bottom" className="flex items-center">
                <span className="material-symbols text-2xl" aria-label="System Settings" role="button">
                  &#xe8b8;
                </span>
              </Tooltip>
            </Link>
          )}

          <Link to="/account" className="relative w-9 h-9 md:w-32 bg-fg border border-gray-500 rounded-sm shadow-xs ml-1.5 sm:ml-3 md:ml-5 md:pl-3 md:pr-10 py-2 text-left sm:text-sm cursor-pointer hover:bg-bg/40" aria-haspopup="listbox" aria-expanded="true">
            <span className="items-center hidden md:flex">
              <span className="block truncate">{user ? user.username : 'err'}</span>
            </span>
            <span className="h-full md:ml-3 md:absolute inset-y-0 md:right-0 flex items-center justify-center md:pr-2 pointer-events-none">
              <span className="material-symbols text-xl text-gray-100">&#xe7fd;</span>
            </span>
          </Link>
        </div>
        <div className="absolute top-0 left-0 w-full h-full px-4 bg-primary flex items-center" style={numMediaItemsSelected ? undefined : { display: 'none' }}>
          <h1 className="text-lg md:text-2xl px-4">{supplant(strings.MessageItemsSelected, [numMediaItemsSelected])}</h1>
          <div className="grow" />
          {!isPodcastLibrary && selectedMediaItemsArePlayable && (
            <Btn color="bg-success" paddingX={4} small className="flex items-center h-9 mr-2" onClick={() => void playSelectedItems()}>
              <span className="material-symbols fill text-2xl -ml-2 pr-1 text-white">play_arrow</span>
              {strings.ButtonPlay}
            </Btn>
          )}
          {isBookLibrary && (
            <Tooltip text={selectedIsFinished ? strings.MessageMarkAsNotFinished : strings.MessageMarkAsFinished} direction="bottom">
              <ReadIconBtn disabled={processingBatch} isRead={selectedIsFinished} onClick={toggleBatchRead} className="mx-1.5" />
            </Tooltip>
          )}
          {userCanUpdate && isBookLibrary && (
            <Tooltip text={strings.LabelAddToCollection} direction="bottom">
              <IconBtn disabled={processingBatch} icon="collections_bookmark" ariaLabel={strings.LabelAddToCollection} onClick={() => openGlobalModal({ kind: 'batchCollections' })} className="mx-1.5" />
            </Tooltip>
          )}
          {userCanUpdate && (
            <Tooltip text={strings.LabelEdit} direction="bottom">
              <IconBtn disabled={processingBatch} icon="edit" bgColor="bg-warning" ariaLabel={strings.LabelEdit} className="mx-1.5" onClick={() => void navigate({ to: '/batch' })} />
            </Tooltip>
          )}
          {userCanDelete && (
            <Tooltip text={strings.ButtonRemove} direction="bottom">
              <IconBtn disabled={processingBatch} icon="delete" bgColor="bg-error" ariaLabel={strings.ButtonRemove} className="mx-1.5" onClick={batchDeleteClick} />
            </Tooltip>
          )}

          {contextMenuItems.length > 0 && !processingBatch && <ContextMenuDropdown items={contextMenuItems} className="ml-1" onAction={contextMenuAction} />}

          <Tooltip text={strings.LabelDeselectAll} direction="bottom" className="flex items-center">
            <span className={`material-symbols text-3xl px-4 hover:text-gray-100 cursor-pointer ${processingBatch ? 'text-gray-400' : ''}`} onClick={cancelSelectionMode}>
              close
            </span>
          </Tooltip>
        </div>
      </div>
    </div>
  )
}
