import { useImperativeHandle, useRef, useState, type Ref } from 'react'
import { api } from '@/lib/http'
import { bytesPretty } from '@/lib/format'
import { useStrings } from '@/lib/i18n'
import { sanitizeFilename } from '@/lib/sanitize'
import { joinPath, type UploadFile, type UploadItem } from '@/lib/upload-helpers'
import { LoadingIndicator } from '../ui/LoadingIndicator'
import { TextInput } from '../ui/TextInput'
import { TextInputWithLabel } from '../ui/TextInputWithLabel'
import { Tooltip } from '../ui/Tooltip'
import { Alert } from '../widgets/Alert'
import { UploadedFilesTable } from '../tables/UploadedFilesTable'

export type UploadStatus = 'uploading' | 'success' | 'failed'

/** Legacy `getData()`: what the upload page sends for one item. */
export interface ItemUploadData {
  index: number
  directory: string
  title: string
  author?: string
  series?: string
  files: UploadFile[]
}

/** The legacy `$refs['itemCard-<index>']` methods the upload page calls. */
export interface ItemUploadCardHandle {
  fetchMetadata(): Promise<void>
  setUploadStatus(status: UploadStatus): void
  setUploadProgress(progress: { loaded: number; total: number }): void
  getData(): ItemUploadData | null
}

interface ItemData {
  title: string
  author?: string
  series?: string
}

/** Legacy `cards/ItemUploadCard.vue`: one staged upload item (title, author, series, directory, files, status). */
export function ItemUploadCard({ item, mediaType, processing, provider, onRemove, ref }: { item: UploadItem; mediaType: string | null; processing: boolean; provider: string | null; onRemove: () => void; ref?: Ref<ItemUploadCardHandle> }) {
  const strings = useStrings()
  const isPodcast = mediaType === 'podcast'
  // Legacy `itemData`: values set in code (the item, fetched metadata) are kept as is; `v-model.trim` trims only what the user
  // types, while the input keeps showing the typed text (`typed`).
  const [itemData, setItemData] = useState<ItemData>(() => ({ title: item.title, author: item.author, series: item.series }))
  const [typed, setTyped] = useState<Partial<ItemData>>({})
  const edit = (key: keyof ItemData) => (value: string) => {
    setTyped((t) => ({ ...t, [key]: value }))
    setItemData((d) => ({ ...d, [key]: value.trim() }))
  }
  const [error, setError] = useState('')
  const [isUploading, setIsUploading] = useState(false)
  const [uploadFailed, setUploadFailed] = useState(false)
  const [uploadSuccess, setUploadSuccess] = useState(false)
  const [isFetchingMetadata, setIsFetchingMetadata] = useState(false)
  const [uploadProgress, setUploadProgressState] = useState({ loaded: 0, total: 0 })

  const data = itemData
  let directory = ''
  if (data.title) {
    // Legacy: a podcast directory is the title as typed (unsanitized); the server checks it.
    directory = isPodcast ? data.title : joinPath(...[data.author, data.series, data.title].filter((p): p is string => !!p).map((part) => sanitizeFilename(part) || ''))
  }

  const latest = useRef({ data, directory, provider, isUploading })
  latest.current = { data, directory, provider, isUploading }

  const fetchMetadata = async () => {
    const { data, provider } = latest.current
    if (!data.title.trim().length) return
    setIsFetchingMetadata(true)
    setError('')
    try {
      // Legacy `URLSearchParams` of the raw values (a missing author or provider is sent as `undefined` / `null`).
      const query = new URLSearchParams({ title: data.title, author: String(data.author), provider: String(provider) })
      const [bestCandidate] = await api.get<{ title: string; author?: string; series?: { series: string }[] }[]>(`/api/search/books?${query}`)
      if (bestCandidate) {
        setItemData((d) => ({ ...d, title: bestCandidate.title, author: bestCandidate.author, series: (bestCandidate.series || [])[0]?.series }))
        setTyped({})
      } else {
        setError(strings.ErrorUploadFetchMetadataNoResults)
      }
    } catch (e) {
      console.error('Failed', e)
      setError(strings.ErrorUploadFetchMetadataAPI)
    } finally {
      setIsFetchingMetadata(false)
    }
  }

  useImperativeHandle(ref, () => ({
    fetchMetadata,
    setUploadStatus(status) {
      setIsUploading(status === 'uploading')
      latest.current.isUploading = status === 'uploading'
      setUploadFailed(status === 'failed')
      setUploadSuccess(status === 'success')
      if (status !== 'uploading') setUploadProgressState({ loaded: 0, total: 0 })
    },
    setUploadProgress(progress) {
      if (latest.current.isUploading && progress) setUploadProgressState({ loaded: progress.loaded || 0, total: progress.total || 0 })
    },
    getData() {
      const { data, directory } = latest.current
      if (!data.title) {
        setError(strings.ErrorUploadLacksTitle)
        return null
      }
      setError('')
      return { index: item.index, directory, ...data, files: item.itemFiles.concat(item.otherFiles) }
    }
  }))

  const uploadProgressPercent = uploadProgress.total === 0 ? 0 : Math.min(100, Math.round((uploadProgress.loaded / uploadProgress.total) * 100))
  const isNonInteractable = isUploading || isFetchingMetadata
  const nonInteractionLabel = isUploading ? strings.MessageUploading : isFetchingMetadata ? strings.LabelFetchingMetadata : undefined
  const directoryLabel = (
    <>
      {strings.LabelDirectory}
      <em className="font-normal text-xs pl-2">(auto)</em>
    </>
  )

  return (
    <div className="relative w-full py-4 px-6 border border-white/10 shadow-lg rounded-md my-6">
      <div className="absolute -top-3 -left-3 w-8 h-8 bg-bg border border-white/10 flex items-center justify-center rounded-full">
        <p className="text-base text-white/80 font-mono">#{item.index}</p>
      </div>

      {!processing && !uploadFailed && !uploadSuccess && (
        <div className="absolute -top-3 -right-3 w-8 h-8 bg-bg border border-white/10 flex items-center justify-center rounded-full hover:bg-error cursor-pointer" onClick={onRemove}>
          <span className="text-base text-white/80 font-mono material-symbols">close</span>
        </div>
      )}

      {!uploadSuccess && !uploadFailed && (
        <>
          {error && (
            <Alert type="error">
              <p className="text-base">{error}</p>
            </Alert>
          )}

          <div className="flex my-2 -mx-2">
            <div className="w-1/2 px-2">
              <TextInputWithLabel
                value={typed.title ?? itemData.title}
                onChange={(title) => {
                  edit('title')(title)
                  setError('')
                }}
                disabled={processing}
                label={strings.LabelTitle}
              />
            </div>
            <div className="w-1/2 px-2">
              {!isPodcast ? (
                <div className="flex items-end">
                  <TextInputWithLabel value={typed.author ?? itemData.author} onChange={edit('author')} disabled={processing} label={strings.LabelAuthor} />
                  <Tooltip html direction="top" text={strings.LabelUploaderItemFetchMetadataHelp}>
                    <button type="button" aria-label={strings.LabelUploaderItemFetchMetadataHelp} className="ml-2 mb-1 w-8 h-8 bg-bg border border-white/10 flex items-center justify-center rounded-full hover:bg-primary cursor-pointer" onClick={() => void fetchMetadata()}>
                      <span className="text-base text-white/80 font-mono material-symbols">sync</span>
                    </button>
                  </Tooltip>
                </div>
              ) : (
                <div className="w-full">
                  <p className="px-1 text-sm font-semibold">{directoryLabel}</p>
                  <TextInput value={directory} disabled className="w-full font-mono text-xs" />
                </div>
              )}
            </div>
          </div>
          {!isPodcast && (
            <div className="flex my-2 -mx-2">
              <div className="w-1/2 px-2">
                <TextInputWithLabel value={typed.series ?? itemData.series} onChange={edit('series')} disabled={processing} label={strings.LabelSeries} note="(optional)" inputClass="h-10" />
              </div>
              <div className="w-1/2 px-2">
                <div className="w-full">
                  <label className="px-1 text-sm font-semibold">{directoryLabel}</label>
                  <TextInput value={directory} disabled className="w-full font-mono text-xs h-10" />
                </div>
              </div>
            </div>
          )}

          <UploadedFilesTable files={item.itemFiles} title={strings.HeaderItemFiles} className="mt-8" />
          {item.otherFiles.length > 0 && <UploadedFilesTable title={strings.HeaderOtherFiles} files={item.otherFiles} />}
          {item.ignoredFiles.length > 0 && <UploadedFilesTable title={strings.HeaderIgnoredFiles} files={item.ignoredFiles} />}
        </>
      )}
      {uploadSuccess && (
        <Alert type="success">
          <p className="text-base">
            "{data.title}" {strings.MessageUploaderItemSuccess}
          </p>
        </Alert>
      )}
      {uploadFailed && (
        <Alert type="error">
          <p className="text-base">
            "{data.title}" {strings.MessageUploaderItemFailed}
          </p>
        </Alert>
      )}

      {isNonInteractable && (
        <div className="absolute top-0 left-0 w-full h-full bg-black/50 flex items-center justify-center z-20">
          <LoadingIndicator>
            <div className="mb-4">
              <span className="text-lg font-medium text-white">{nonInteractionLabel}</span>
            </div>

            {isUploading && (
              <div className="w-64 mx-auto mb-2">
                <div className="flex items-center justify-center mb-2">
                  <span className="text-sm font-medium text-white/60 text-center w-full">{`${uploadProgressPercent}% (${bytesPretty(uploadProgress.loaded)} / ${bytesPretty(uploadProgress.total)})`}</span>
                </div>
                <div className="w-full bg-primary/20 rounded-full h-2.5">
                  <div className="bg-green-500 h-2.5 rounded-full transition-all duration-300 ease-out" style={{ width: uploadProgressPercent + '%' }}></div>
                </div>
              </div>
            )}
          </LoadingIndicator>
        </div>
      )}
    </div>
  )
}
