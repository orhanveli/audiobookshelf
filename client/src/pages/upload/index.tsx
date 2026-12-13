import { useEffect, useRef, useState, type ChangeEvent } from 'react'
import { useLibraries } from '@/api/libraries'
import { useSearchProviders } from '@/api/search-providers'
import { uploadWithProgress } from '@/api/upload'
import { ItemUploadCard, type ItemUploadCardHandle, type ItemUploadData, type UploadStatus } from '@/components/cards/ItemUploadCard'
import { UploadedFilesTable } from '@/components/tables/UploadedFilesTable'
import { Btn } from '@/components/ui/Btn'
import { Dropdown } from '@/components/ui/Dropdown'
import { TextInputWithLabel } from '@/components/ui/TextInputWithLabel'
import { ToggleSwitch } from '@/components/ui/ToggleSwitch'
import { Tooltip } from '@/components/ui/Tooltip'
import { Alert } from '@/components/widgets/Alert'
import { Constants } from '@/lib/constants'
import { api } from '@/lib/http'
import { getString, useStrings } from '@/lib/i18n'
import { errorText } from '@/lib/item-edit'
import { toast } from '@/lib/toast'
import { getItemsFromDrop, getItemsFromPicker, joinPath, type UploadFile, type UploadItem, type UploadItemsResult } from '@/lib/upload-helpers'
import { useLibraryStore } from '@/stores/library'
import { usePlayerStore } from '@/stores/player'

const inputAccept = Object.values(Constants.SupportedFileTypes).flatMap((types) => types.map((t) => `.${t}`))
const isIOS = () => /iPad|iPhone|iPod/.test(window.navigator.userAgent) && !(window as { MSStream?: unknown }).MSStream
// Checks dragging file or folder and not an element on the page
const isDraggingFile = (e: DragEvent) => !!e.dataTransfer?.types && e.dataTransfer.types.indexOf('Files') >= 0
// Legacy reads the non-standard `fromElement` (undefined outside Chrome and Safari).
const fromElement = (e: DragEvent) => (e as DragEvent & { fromElement?: Element | null }).fromElement

/** Legacy `pages/upload/index.vue`. */
export function Page() {
  const strings = useStrings()
  const streaming = usePlayerStore((s) => !!s.streamLibraryItem)
  const libraries = useLibraries().data ?? []
  const providerLists = useSearchProviders().data
  const [ios] = useState(isIOS)

  const [isDragging, setIsDragging] = useState(false)
  const [error, setError] = useState('')
  const [items, setItems] = useState<UploadItem[]>([])
  const [ignoredFiles, setIgnoredFiles] = useState<UploadFile[]>([])
  const [selectedLibraryId, setSelectedLibraryId] = useState<string | null>(() => useLibraryStore.getState().currentLibraryId)
  const [selectedFolderId, setSelectedFolderId] = useState<string | null>(null)
  const [processing, setProcessing] = useState(false)
  const [uploadFinished, setUploadFinished] = useState(false)
  const [fetchEnabled, setFetchEnabled] = useState(false)
  const [provider, setProvider] = useState<string | null>(null)
  const [selectionCount, setSelectionCount] = useState(0)

  const pageRef = useRef<HTMLDivElement>(null)
  const fileInput = useRef<HTMLInputElement>(null)
  const fileFolderInput = useRef<HTMLInputElement>(null)
  const cards = useRef(new Map<number, ItemUploadCardHandle>())

  const selectedLibrary = libraries.find((lib) => lib.id === selectedLibraryId)
  const selectedLibraryMediaType = selectedLibrary ? selectedLibrary.mediaType : null
  const selectedLibraryIsPodcast = selectedLibraryMediaType === 'podcast'
  const providers = (selectedLibraryIsPodcast ? providerLists?.podcasts : providerLists?.books) ?? []
  const canFetchMetadata = !selectedLibraryIsPodcast && fetchEnabled
  const selectedFolder = selectedLibrary?.folders.find((fold) => fold.id === selectedFolderId)
  const libraryItems = libraries.map((lib) => ({ value: lib.id, text: lib.name }))
  const folderItems = (selectedLibrary?.folders ?? []).map((fold) => ({ value: fold.id, text: fold.fullPath }))
  const uploadReady = !items.length && !ignoredFiles.length && !uploadFinished

  // Legacy `setDefaultFolder` + `setMetadataProvider` (`provider ||= …`: the first library's provider sticks).
  const applyLibraryDefaults = (library: typeof selectedLibrary, folderId: string | null) => {
    if (!folderId && library?.folders.length) setSelectedFolderId(library.folders[0].id)
    setProvider((p) => p || library?.provider || null)
  }

  // Legacy `selectedLibrary` watcher: the library list may load after mount.
  useEffect(() => {
    if (selectedLibrary && !selectedFolderId) applyLibraryDefaults(selectedLibrary, null)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedLibrary])

  const libraryChanged = (id: string) => {
    setSelectedLibraryId(id)
    const library = libraries.find((lib) => lib.id === id)
    let folderId = selectedFolderId
    if (folderId && !library?.folders.find((fold) => fold.id === folderId)) folderId = null
    setSelectedFolderId(folderId)
    applyLibraryDefaults(library, folderId)
  }

  const reset = () => {
    setError('')
    setItems([])
    setIgnoredFiles([])
    setUploadFinished(false)
    if (fileInput.current) fileInput.current.value = ''
    if (fileFolderInput.current) fileFolderInput.current.value = ''
  }

  const removeItem = (item: UploadItem) => {
    const rest = items.filter((b) => b.index !== item.index)
    if (!rest.length) reset()
    else setItems(rest)
  }

  const onItemsSelected = (itemResults: UploadItemsResult) => {
    console.log('Upload results', itemResults)
    if ('error' in itemResults) {
      setError(itemResults.error)
      setItems([])
      setIgnoredFiles([])
      return
    }
    setError('')
    setItems(itemResults.items)
    setIgnoredFiles(itemResults.ignoredFiles)
    // Legacy `setTimeout(attemptMetadataFetch)`: after the new cards mount.
    setSelectionCount((n) => n + 1)
  }

  // Legacy `attemptMetadataFetch`.
  useEffect(() => {
    if (!selectionCount || !canFetchMetadata) return
    for (const item of items) void cards.current.get(item.index)?.fetchMetadata()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectionCount])

  const latest = useRef({ uploadReady, isDragging, selectedLibraryMediaType, onItemsSelected })
  latest.current = { uploadReady, isDragging, selectedLibraryMediaType, onItemsSelected }

  useEffect(() => {
    const dragenter = (e: DragEvent) => {
      e.preventDefault()
      if (latest.current.uploadReady && isDraggingFile(e) && !latest.current.isDragging) setIsDragging(true)
    }
    const dragleave = (e: DragEvent) => {
      e.preventDefault()
      if (!fromElement(e) && latest.current.isDragging) setIsDragging(false)
    }
    // This is required to catch the drop event
    const dragover = (e: DragEvent) => e.preventDefault()
    const drop = async (e: DragEvent) => {
      e.preventDefault()
      setIsDragging(false)
      const itemResults = await getItemsFromDrop(e.dataTransfer?.items || [], latest.current.selectedLibraryMediaType)
      latest.current.onItemsSelected(itemResults)
    }
    window.addEventListener('dragenter', dragenter)
    window.addEventListener('dragleave', dragleave)
    window.addEventListener('dragover', dragover)
    window.addEventListener('drop', drop)
    return () => {
      window.removeEventListener('dragenter', dragenter)
      window.removeEventListener('dragleave', dragleave)
      window.removeEventListener('dragover', dragover)
      window.removeEventListener('drop', drop)
    }
  }, [])

  const inputChanged = (e: ChangeEvent<HTMLInputElement>) => {
    if (!e.target.files) return
    const files = Array.from(e.target.files)
    if (files.length) onItemsSelected(getItemsFromPicker(files, selectedLibraryMediaType))
  }

  const setCardStatus = (index: number, status: UploadStatus) => {
    const card = cards.current.get(index)
    if (!card) console.error('Book card ref not found', index)
    else card.setUploadStatus(status)
  }

  const uploadItem = async (item: ItemUploadData): Promise<boolean> => {
    const form = new FormData()
    form.set('title', item.title)
    if (!selectedLibraryIsPodcast) {
      form.set('author', item.author || '')
      form.set('series', item.series || '')
    }
    form.set('library', selectedLibraryId ?? '')
    form.set('folder', selectedFolderId ?? '')
    item.files.forEach((file, index) => form.set(`${index}`, file))
    try {
      await uploadWithProgress('/api/upload', form, (loaded, total) => cards.current.get(item.index)?.setUploadProgress({ loaded, total }))
      return true
    } catch (error) {
      console.error('Failed to upload item', error)
      toast.error(errorText(error, 'Oops, something went wrong...'))
      return false
    }
  }

  const validateItems = (): ItemUploadData[] | false => {
    const itemData: ItemUploadData[] = []
    for (const item of items) {
      const card = cards.current.get(item.index)
      if (!card) {
        console.error('Invalid item index no ref', item.index)
        return false
      }
      const data = card.getData()
      if (!data) return false
      itemData.push(data)
    }
    return itemData
  }

  const submit = async () => {
    if (!selectedFolderId || !selectedLibraryId || !selectedFolder) {
      toast.error('Must select library and folder')
      pageRef.current?.scroll?.({ top: 0, left: 0, behavior: 'smooth' })
      return
    }
    const toUpload = validateItems()
    if (!toUpload) {
      toast.error('Some invalid items')
      return
    }
    setProcessing(true)

    // Check if path already exists before starting upload: uploading fails if path already exists
    const itemsToUpload: ItemUploadData[] = []
    for (const item of toUpload) {
      const exists = await api
        .post<{ exists: boolean; libraryItemTitle?: string }>('/api/filesystem/pathexists', { directory: item.directory, folderPath: selectedFolder.fullPath })
        .then((data) => {
          if (data.exists) {
            if (data.libraryItemTitle) toast.error(getString('ToastUploaderItemExistsInSubdirectoryError', [data.libraryItemTitle]))
            else toast.error(getString('ToastUploaderFilepathExistsError', [joinPath(selectedFolder.fullPath, item.directory)]))
          }
          return data.exists
        })
        .catch((error: unknown) => {
          console.error('Failed to check if filepath exists', error)
          return false
        })
      if (!exists) itemsToUpload.push(item)
    }

    for (const item of itemsToUpload) {
      setCardStatus(item.index, 'uploading')
      const result = await uploadItem(item)
      setCardStatus(item.index, result ? 'success' : 'failed')
    }
    setProcessing(false)
    setUploadFinished(true)
  }

  const folderAttrs = { webkitdirectory: '' }

  return (
    <div ref={pageRef} id="page-wrapper" className={`page p-1 sm:p-6 overflow-y-auto ${streaming ? 'streaming' : ''}`}>
      <div className="w-full max-w-6xl mx-auto">
        {/* Library & folder picker */}
        <div className="flex flex-wrap my-6 md:-mx-2">
          <div className="w-full md:w-1/5 px-2">
            <Dropdown value={selectedLibraryId} onChange={libraryChanged} items={libraryItems} label={strings.LabelLibrary} disabled={!!items.length} />
          </div>
          <div className="w-full md:w-3/5 px-2">
            <Dropdown value={selectedFolderId} onChange={setSelectedFolderId} items={folderItems} disabled={!selectedLibraryId || !!items.length} label={strings.LabelFolder} />
          </div>
          <div className="w-full md:w-1/5 px-2">
            <TextInputWithLabel value={selectedLibraryMediaType} readonly label={strings.LabelMediaType} />
          </div>
        </div>

        {!selectedLibraryIsPodcast && (
          <div className="flex items-center mb-6 px-2 md:px-0">
            <label className="flex cursor-pointer pt-4">
              <ToggleSwitch value={fetchEnabled} onChange={setFetchEnabled} label={strings.LabelAutoFetchMetadata} className="inline-flex" />
              <span className="pl-2 text-base">{strings.LabelAutoFetchMetadata}</span>
            </label>
            <Tooltip text={strings.LabelAutoFetchMetadataHelp} className="inline-flex pt-4">
              <span className="pl-1 material-symbols icon-text text-sm cursor-pointer">info</span>
            </Tooltip>

            <div className="grow ml-4">
              <Dropdown value={provider} onChange={setProvider} items={providers} label={strings.LabelProvider} />
            </div>
          </div>
        )}

        {error && (
          <Alert type="error">
            <p className="text-lg">{error}</p>
          </Alert>
        )}

        {/* Picker display */}
        {!items.length && !ignoredFiles.length ? (
          <div className={`w-full mx-auto border border-white/20 px-4 md:px-12 pt-12 pb-4 my-12 relative ${isDragging ? 'bg-primary/40' : 'border-dashed'}`}>
            <p className="text-2xl text-center">{isDragging ? strings.LabelUploaderDropFiles : ios ? strings.LabelUploaderDragAndDropFilesOnly : strings.LabelUploaderDragAndDrop}</p>
            <p className="text-center text-sm my-5">{strings.MessageOr}</p>
            <div className="w-full max-w-xl mx-auto">
              <div className="flex">
                <Btn className="w-full mx-1" onClick={() => fileInput.current?.click()}>
                  {strings.ButtonChooseFiles}
                </Btn>
                {!ios && (
                  <Btn className="w-full mx-1" onClick={() => fileFolderInput.current?.click()}>
                    {strings.ButtonChooseAFolder}
                  </Btn>
                )}
              </div>
            </div>
            <div className="pt-8 text-center">
              <p className="text-xs text-white/50 font-mono mb-4">
                <strong>{strings.LabelSupportedFileTypes}: </strong>
                {inputAccept.join(', ')}
              </p>

              <p className="text-sm text-white/70">
                {!ios && <span>{strings.NoteUploaderFoldersWithMediaFiles}</span>} {selectedLibraryMediaType === 'book' && <span>{strings.NoteUploaderOnlyAudioFiles}</span>}
              </p>
            </div>
          </div>
        ) : (
          // Item list header
          <div className="w-full flex items-center pb-4 border-b border-white/10">
            <p className="text-lg lowercase">{items.length === 1 ? `1 ${strings.LabelItem}` : getString('LabelXItems', [items.length])}</p>
            <div className="grow" />
            <Btn disabled={processing} small onClick={reset}>
              {strings.ButtonReset}
            </Btn>
          </div>
        )}

        {/* Alerts */}
        {!items.length && !uploadReady && (
          <Alert type="error" className="my-4">
            <p className="text-lg">{strings.MessageNoItemsFound}</p>
          </Alert>
        )}
        {ignoredFiles.length > 0 && (
          <Alert type="warning" className="my-4">
            <div className="w-full pr-12">
              <p className="text-base mb-1">{strings.NoteUploaderUnsupportedFiles}</p>
              <UploadedFilesTable files={ignoredFiles} title={strings.HeaderIgnoredFiles} className="text-white" />
              <p className="text-xs text-white/50 font-mono pt-1">
                <strong>{strings.LabelSupportedFileTypes}: </strong>
                {inputAccept.join(', ')}
              </p>
            </div>
          </Alert>
        )}

        {/* Item Upload cards (keyed by index like legacy, so a new drop over shown cards keeps their typed fields) */}
        {items.map((item) => (
          <ItemUploadCard
            key={item.index}
            ref={(card) => {
              if (card) cards.current.set(item.index, card)
              else cards.current.delete(item.index)
            }}
            mediaType={selectedLibraryMediaType}
            item={item}
            provider={provider}
            processing={processing}
            onRemove={() => removeItem(item)}
          />
        ))}

        {/* Upload/Reset btns */}
        <div className="flex justify-end pb-8 pt-4" style={items.length ? undefined : { display: 'none' }}>
          {!uploadFinished ? (
            <Btn color="bg-success" loading={processing} onClick={() => void submit()}>
              {strings.ButtonUpload}
            </Btn>
          ) : (
            <Btn onClick={reset}>{strings.ButtonReset}</Btn>
          )}
        </div>
      </div>

      <input ref={fileInput} type="file" multiple accept={ios ? '' : inputAccept.join(',')} className="hidden" data-testid="upload-files" onChange={inputChanged} />
      {!ios && <input ref={fileFolderInput} type="file" {...folderAttrs} multiple accept={inputAccept.join(',')} className="hidden" data-testid="upload-folder" onChange={inputChanged} />}
    </div>
  )
}
