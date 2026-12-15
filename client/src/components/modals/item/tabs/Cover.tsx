import { apiErrorText } from '@/lib/http'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { removeCover as removeCoverRequest, setCoverFromUrl, setLocalCover, uploadCover, useAuthedObjectUrl } from '@/api/item-edit'
import { useBookCoverAspectRatio } from '@/api/libraries'
import { useSearchProviders } from '@/api/search-providers'
import type { LibraryFile } from '@/api/types/item-page'
import type { LibraryItem } from '@/api/types/library-item'
import { getLibraryItemCoverSrcById, placeholderCoverSrc } from '@/lib/covers'
import { type ItemEditTabProps } from '@/lib/item-edit'
import { useStrings } from '@/lib/i18n'
import { userCan } from '@/lib/permissions'
import { useSocket, useSocketEvent } from '@/lib/socket'
import { toast } from '@/lib/toast'
import { useSession } from '@/stores/session'
import { PreviewCover } from '../../../covers/PreviewCover'
import { Btn } from '../../../ui/Btn'
import { Dropdown } from '../../../ui/Dropdown'
import { FileInput } from '../../../ui/FileInput'
import { TextInput } from '../../../ui/TextInput'
import { TextInputWithLabel } from '../../../ui/TextInputWithLabel'
import { Tooltip } from '../../../ui/Tooltip'

/** Legacy `init` provider: `itunes` for podcasts; for books the stored provider, migrating `all` to `best` once. */
function initialProvider(isPodcast: boolean): string {
  if (isPodcast) return 'itunes'
  const migrationKey = 'book-cover-provider-migrated'
  const currentProvider = localStorage.getItem('book-cover-provider') || localStorage.getItem('book-provider') || 'google'
  if (!localStorage.getItem(migrationKey) && currentProvider === 'all') {
    localStorage.setItem('book-cover-provider', 'best')
    localStorage.setItem(migrationKey, 'true')
    return 'best'
  }
  return currentProvider
}

const generateRequestId = () => `cover-search-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`

/** A local image file, loaded with the Authorization header (P4-R18; legacy put `?token=` in the URL). */
function LocalCover({ libraryItemId, file, width, bookCoverAspectRatio }: { libraryItemId: string; file: LibraryFile; width: number; bookCoverAspectRatio: number }) {
  const src = useAuthedObjectUrl(`/api/items/${libraryItemId}/file/${file.ino}`)
  return <PreviewCover src={src} width={width} bookCoverAspectRatio={bookCoverAspectRatio} />
}

/** Legacy `modals/item/tabs/Cover.vue`. Cover search runs over the socket (`search_covers` / `cover_search_*`). */
export function Cover({ libraryItem, setProcessing }: ItemEditTabProps) {
  const strings = useStrings()
  const { socket, connected } = useSocket()
  const userCanUpload = useSession((s) => userCan(s.user, 'upload'))
  const userCanDelete = useSession((s) => userCan(s.user, 'delete'))
  const bookCoverAspectRatio = useBookCoverAspectRatio()
  const providersData = useSearchProviders().data
  const isPodcast = libraryItem.mediaType === 'podcast'
  const media = libraryItem.media
  const metadata = media.metadata as { title?: string | null; authorName?: string }
  const coverPath = media.coverPath
  const coverUrl = coverPath ? getLibraryItemCoverSrcById(libraryItem.id, libraryItem.updatedAt, true) : placeholderCoverSrc
  const localCovers = ((libraryItem.libraryFiles as LibraryFile[] | undefined) || []).filter((f) => f.fileType === 'image')
  const providers = (isPodcast ? providersData?.podcasts : providersData?.booksCovers) ?? []

  const [processingUpload, setProcessingUpload] = useState(false)
  const [searchTitle, setSearchTitle] = useState('')
  const [searchAuthor, setSearchAuthor] = useState('')
  const [imageUrl, setImageUrl] = useState('')
  const [coversFound, setCoversFound] = useState<string[]>([])
  const [hasSearched, setHasSearched] = useState(false)
  const [showLocalCovers, setShowLocalCovers] = useState(false)
  const [previewUpload, setPreviewUpload] = useState<string | null>(null)
  const [selectedFile, setSelectedFile] = useState<File | null>(null)
  const [provider, setProvider] = useState('google')
  const [currentSearchRequestId, setCurrentSearchRequestId] = useState<string | null>(null)
  const [searchInProgress, setSearchInProgress] = useState(false)
  const fileInput = useRef<{ reset: () => void }>(null)

  // Legacy `libraryItem` watcher (immediate) → `init`.
  const [initFor, setInitFor] = useState<LibraryItem | null>(null)
  if (initFor !== libraryItem) {
    setInitFor(libraryItem)
    setShowLocalCovers(false)
    const title = metadata.title || ''
    const author = metadata.authorName || ''
    if (coversFound.length && (searchTitle !== title || searchAuthor !== author)) {
      setCoversFound([])
      setHasSearched(false)
    }
    setImageUrl('')
    setSearchTitle(title)
    setSearchAuthor(author)
    setProvider(initialProvider(isPodcast))
  }

  const searchTitleLabel = provider.startsWith('audible') ? strings.LabelSearchTitleOrASIN : provider == 'itunes' ? strings.LabelSearchTerm : strings.LabelSearchTitle

  const isCurrent = (requestId?: string) => !!requestId && requestId === currentSearchRequestId
  const endSearch = () => {
    setSearchInProgress(false)
    setCurrentSearchRequestId(null)
  }
  useSocketEvent('cover_search_result', (data) => {
    if (!isCurrent(data.requestId)) return
    // Add new covers to the list (avoiding duplicates)
    setCoversFound((found) => [...found, ...data.covers.filter((cover) => !found.includes(cover))])
  })
  useSocketEvent('cover_search_complete', (data) => isCurrent(data.requestId) && endSearch())
  useSocketEvent('cover_search_cancelled', (data) => isCurrent(data.requestId) && endSearch())
  useSocketEvent('cover_search_error', (data) => {
    if (!isCurrent(data.requestId)) return
    console.error('[Cover Search] Search error:', data.error)
    toast.error(strings.ToastCoverSearchFailed)
    endSearch()
  })
  useSocketEvent('cover_search_provider_error', (data) => {
    if (!isCurrent(data.requestId)) return
    console.warn(`[Cover Search] Provider ${data.provider} failed:`, data.error)
  })
  // Legacy `handleSocketDisconnect`: the server can't send results anymore.
  useEffect(() => {
    if (!connected) endSearch()
  }, [connected])

  const cancelCurrentSearch = () => {
    if (!currentSearchRequestId || !socket || !connected) {
      console.error('[Cover Search] Socket not connected')
      toast.error(strings.ToastConnectionNotAvailable)
      return
    }
    socket.emit('cancel_cover_search', currentSearchRequestId)
    endSearch()
  }

  // Legacy `beforeDestroy`: cancel an ongoing search.
  const latest = useRef({ searchInProgress, currentSearchRequestId, socket, connected })
  latest.current = { searchInProgress, currentSearchRequestId, socket, connected }
  useEffect(
    () => () => {
      const l = latest.current
      if (!l.searchInProgress) return
      if (l.currentSearchRequestId && l.socket && l.connected) l.socket.emit('cancel_cover_search', l.currentSearchRequestId)
      else {
        console.error('[Cover Search] Socket not connected')
        toast.error(strings.ToastConnectionNotAvailable)
      }
    },
    []
  )

  const submitSearchForm = (e: FormEvent) => {
    e.preventDefault()
    if (!socket || !connected) {
      console.error('[Cover Search] Socket not connected')
      toast.error(strings.ToastConnectionNotAvailable)
      return
    }
    // Cancel any existing search
    if (searchInProgress) cancelCurrentSearch()
    try {
      localStorage.setItem('book-cover-provider', provider)
    } catch (error) {
      console.error('PersistProvider', error)
    }
    setCoversFound([])
    setHasSearched(true)
    setSearchInProgress(true)
    const requestId = generateRequestId()
    setCurrentSearchRequestId(requestId)
    socket.emit('search_covers', { requestId, title: searchTitle, author: searchAuthor || '', provider, podcast: isPodcast })
  }

  const resetCoverPreview = () => {
    fileInput.current?.reset()
    setPreviewUpload(null)
    setSelectedFile(null)
  }
  // Legacy never revoked the preview URL; revoked here when it is replaced or the tab unmounts.
  useEffect(() => () => void (previewUpload && URL.revokeObjectURL(previewUpload)), [previewUpload])

  const fileUploadSelected = (file: File) => {
    setPreviewUpload(URL.createObjectURL(file))
    setSelectedFile(file)
  }

  const submitCoverUpload = () => {
    if (!selectedFile) return
    setProcessingUpload(true)
    uploadCover(libraryItem.id, selectedFile)
      .then((data) => {
        if (data?.error) toast.error(data.error)
        else resetCoverPreview()
      })
      .catch((error) => {
        console.error('Failed', error)
        toast.error(apiErrorText(error) || strings.ToastUnknownError)
      })
      .finally(() => setProcessingUpload(false))
  }

  const removeCover = () => {
    if (!coverPath) return
    setProcessing(true)
    removeCoverRequest(libraryItem.id)
      .catch((error) => {
        console.error('Failed to remove cover', error)
        const msg = apiErrorText(error)
        if (msg) toast.error(msg)
      })
      .finally(() => setProcessing(false))
  }

  const updateCover = (cover: string) => {
    if (!cover.startsWith('http:') && !cover.startsWith('https:')) {
      toast.error(strings.ToastInvalidUrl)
      return
    }
    setProcessing(true)
    setCoverFromUrl(libraryItem.id, cover)
      .then(() => setImageUrl(''))
      .catch((error) => {
        console.error('Failed to update cover', error)
        toast.error(apiErrorText(error) || strings.ToastCoverUpdateFailed)
      })
      .finally(() => setProcessing(false))
  }

  const setCover = (coverFile: LibraryFile) => {
    setProcessing(true)
    setLocalCover(libraryItem.id, coverFile.metadata.path)
      .catch((error) => {
        console.error('Failed to set local cover', error)
        toast.error(apiErrorText(error) || strings.ToastCoverUpdateFailed)
      })
      .finally(() => setProcessing(false))
  }

  return (
    <div className="w-full h-full overflow-hidden overflow-y-auto px-2 sm:px-4 py-6 relative">
      <div className="flex flex-col sm:flex-row mb-4">
        <div className="relative self-center md:self-start">
          <PreviewCover src={coverUrl} width={120} bookCoverAspectRatio={bookCoverAspectRatio} />

          {/* book cover overlay */}
          {coverPath && (
            <div className="absolute top-0 left-0 w-full h-full z-10 opacity-0 hover:opacity-100 transition-opacity duration-100">
              <div className="absolute top-0 left-0 w-full h-16 bg-linear-to-b from-black-600 to-transparent" />
              {userCanDelete && (
                <div className="p-1 absolute top-1 right-1 text-red-500 rounded-full w-8 h-8 cursor-pointer hover:text-red-400 shadow-xs" onClick={removeCover}>
                  <Tooltip html direction="top" text={strings.LabelRemoveCover}>
                    <span className="material-symbols text-2xl">delete</span>
                  </Tooltip>
                </div>
              )}
            </div>
          )}
        </div>
        <div className="grow sm:pl-2 md:pl-6 sm:pr-2 mt-6 md:mt-0">
          <div className="flex items-center">
            {userCanUpload && (
              <div className="w-10 md:w-40 pr-2 md:min-w-32">
                <FileInput ref={fileInput} onChange={fileUploadSelected}>
                  <span className="hidden md:inline-block">{strings.ButtonUploadCover}</span>
                  <span className="material-symbols text-2xl inline-block md:hidden!">upload</span>
                </FileInput>
              </div>
            )}

            <form
              className="flex grow"
              onSubmit={(e) => {
                e.preventDefault()
                updateCover(imageUrl)
              }}
            >
              <TextInput value={imageUrl} onChange={setImageUrl} placeholder={strings.LabelImageURLFromTheWeb} className="h-9 w-full" />
              <Btn color="bg-success" type="submit" paddingX={4} disabled={!imageUrl} className="ml-2 sm:ml-3 w-24 h-9">
                {strings.ButtonSubmit}
              </Btn>
            </form>
          </div>

          {localCovers.length > 0 && (
            <div className="mb-4 mt-6 border-t border-b border-white/10">
              <div className="flex items-center justify-center py-2">
                <p>
                  {localCovers.length} local image{localCovers.length !== 1 ? 's' : ''}
                </p>
                <div className="grow" />
                <Btn small onClick={() => setShowLocalCovers((v) => !v)}>
                  {showLocalCovers ? strings.ButtonHide : strings.ButtonShow}
                </Btn>
              </div>

              {showLocalCovers && (
                <div className="flex items-center justify-center flex-wrap pb-2">
                  {localCovers.map((localCoverFile) => (
                    <div key={localCoverFile.ino} className={`m-0.5 mb-5 border-2 border-transparent hover:border-yellow-300 cursor-pointer ${localCoverFile.metadata.path === coverPath ? 'border-yellow-300' : ''}`} onClick={() => setCover(localCoverFile)}>
                      <div className="h-24 bg-primary" style={{ width: 96 / bookCoverAspectRatio + 'px' }}>
                        <LocalCover libraryItemId={libraryItem.id} file={localCoverFile} width={96 / bookCoverAspectRatio} bookCoverAspectRatio={bookCoverAspectRatio} />
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
      <form onSubmit={submitSearchForm}>
        <div className="flex flex-wrap sm:flex-nowrap items-center justify-start -mx-1">
          <div className="w-48 grow p-1">
            <Dropdown value={provider} onChange={setProvider} items={providers} disabled={searchInProgress} label={strings.LabelProvider} small />
          </div>
          <div className="w-72 grow p-1">
            <TextInputWithLabel value={searchTitle} onChange={setSearchTitle} disabled={searchInProgress} label={searchTitleLabel} placeholder={strings.PlaceholderSearch} />
          </div>
          <div className="w-72 grow p-1" style={{ display: provider != 'itunes' && provider != 'audiobookcovers' ? undefined : 'none' }}>
            <TextInputWithLabel value={searchAuthor} onChange={setSearchAuthor} disabled={searchInProgress} label={strings.LabelAuthor} />
          </div>
          {!searchInProgress ? (
            <Btn className="mt-5 ml-1 md:min-w-24" paddingX={4} type="submit">
              {strings.ButtonSearch}
            </Btn>
          ) : (
            <Btn
              className="mt-5 ml-1 md:min-w-24"
              paddingX={4}
              type="button"
              color="bg-error"
              onClick={(e) => {
                e.preventDefault()
                cancelCurrentSearch()
              }}
            >
              {strings.ButtonCancel}
            </Btn>
          )}
        </div>
      </form>
      {hasSearched && (
        <div className="flex items-center flex-wrap justify-center sm:max-h-80 sm:overflow-y-scroll mt-2 max-w-full">
          {searchInProgress && !coversFound.length && <p className="text-gray-300 py-4">{strings.MessageLoading}</p>}
          {!searchInProgress && !coversFound.length && <p className="text-gray-300 py-4">{strings.MessageNoCoversFound}</p>}
          {coversFound.map((cover) => (
            <div key={cover} className={`m-0.5 mb-5 border-2 border-transparent hover:border-yellow-300 cursor-pointer ${cover === coverPath ? 'border-yellow-300' : ''}`} onClick={() => updateCover(cover)}>
              <PreviewCover src={cover} width={80} showOpenNewTab bookCoverAspectRatio={bookCoverAspectRatio} />
            </div>
          ))}
        </div>
      )}

      {previewUpload && (
        <div className="absolute top-0 left-0 w-full h-full z-10 bg-bg p-8">
          <p className="text-lg">{strings.HeaderPreviewCover}</p>
          <span className="absolute top-4 right-4 material-symbols text-2xl cursor-pointer" onClick={resetCoverPreview}>
            close
          </span>
          <div className="flex justify-center py-4">
            <PreviewCover src={previewUpload} width={240} bookCoverAspectRatio={bookCoverAspectRatio} />
          </div>
          <div className="absolute bottom-0 right-0 flex py-4 px-5">
            <Btn disabled={processingUpload} className="mx-2" onClick={resetCoverPreview}>
              {strings.ButtonReset}
            </Btn>
            <Btn loading={processingUpload} color="bg-success" onClick={submitCoverUpload}>
              {strings.ButtonUpload}
            </Btn>
          </div>
        </div>
      )}
    </div>
  )
}
