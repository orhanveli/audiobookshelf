import { skipToken, useQuery } from '@tanstack/react-query'
import { Link, useLocation, useNavigate, useParams, useSearch } from '@tanstack/react-router'
import { useEffect, useRef, useState } from 'react'
import { useMetadataObject, useToolsItem } from '@/api/audiobook-tools'
import { qk } from '@/api/keys'
import type { ExpandedBookItem } from '@/api/types/audiobook-tools'
import type { TasksResponse } from '@/api/types/misc'
import { Btn } from '@/components/ui/Btn'
import { Checkbox } from '@/components/ui/Checkbox'
import { Dropdown } from '@/components/ui/Dropdown'
import { TextInputWithLabel } from '@/components/ui/TextInputWithLabel'
import { Alert } from '@/components/widgets/Alert'
import { EncoderOptionsCard, type EncoderOptionsCardHandle, type EncodingOptions } from '@/components/widgets/EncoderOptionsCard'
import { bytesPretty, secondsToTimestamp } from '@/lib/format'
import { ApiError, api } from '@/lib/http'
import { getString, useStrings } from '@/lib/i18n'
import { useSocketEvent } from '@/lib/socket'
import { toast } from '@/lib/toast'
import { usePlayerStore } from '@/stores/player'
import { useTaskProgress } from '@/stores/task-progress'
import { useUiStore } from '@/stores/ui'

type Tool = 'embed' | 'm4b'

/** Vue's `{{ value }}`: nothing for null/undefined, JSON for objects and arrays. */
function displayValue(value: unknown): string {
  if (value === null || value === undefined) return ''
  return typeof value === 'object' ? JSON.stringify(value, null, 2) : String(value)
}

/** Legacy `pages/audiobook/_id/manage.vue` (the route's `beforeLoad` did its asyncData checks and loaded the item). */
export function Page() {
  const { id } = useParams({ strict: false }) as { id: string }
  return <ManageTools libraryItemId={id} />
}

export function ManageTools({ libraryItemId }: { libraryItemId: string }) {
  const libraryItem = useToolsItem<ExpandedBookItem>(libraryItemId).data
  return libraryItem ? <Manage libraryItem={libraryItem} /> : null
}

function Manage({ libraryItem }: { libraryItem: ExpandedBookItem }) {
  const strings = useStrings()
  const navigate = useNavigate()
  const { pathname } = useLocation()
  const libraryItemId = libraryItem.id
  const { tool } = useSearch({ strict: false }) as { tool?: string }
  const streaming = usePlayerStore((s) => !!s.streamLibraryItem)
  const { data: metadataObject, refetch: refetchMetadataObject } = useMetadataObject(libraryItemId)
  // The layout loads and keeps the tasks (socket `task_*`); this only reads them, like legacy's store getters.
  const tasksData = useQuery<TasksResponse>({ queryKey: qk.tasks(), queryFn: skipToken }).data
  const audioFilesEncoding = useTaskProgress((s) => s.audioFilesEncoding[libraryItemId]) ?? {}
  const audioFilesFinished = useTaskProgress((s) => s.audioFilesFinished[libraryItemId]) ?? {}
  const progress = useTaskProgress((s) => s.taskProgress[libraryItemId]) || '0%'
  const encoderOptionsCard = useRef<EncoderOptionsCardHandle>(null)

  const [selectedTool, setSelectedTool] = useState<Tool>(tool === 'm4b' ? 'm4b' : 'embed')
  const [processing, setProcessing] = useState(false)
  const [isCancelingEncode, setIsCancelingEncode] = useState(false)
  // Legacy: anything but a stored 0 means back up.
  const [shouldBackupAudioFiles, setShouldBackupAudioFiles] = useState(() => localStorage.getItem('embedMetadataShouldBackup') !== '0')

  const media = libraryItem.media
  const audioFiles = (media.audioFiles ?? []).filter((af) => !af.exclude)
  const metadataChapters = media.chapters ?? []
  const isEmbedTool = selectedTool === 'embed'
  const isM4BTool = selectedTool === 'm4b'
  const tasks = (tasksData?.tasks ?? []).filter((t) => t.data?.libraryItemId === libraryItemId)
  const embedTask = tasks.find((t) => t.action === 'embed-metadata')
  const encodeTask = tasks.find((t) => t.action === 'encode-m4b')
  const task = isEmbedTool ? embedTask : encodeTask
  const isTaskFinished = !!task?.isFinished
  const taskFailed = isTaskFinished && !!task?.isFailed
  const taskError = taskFailed ? task?.error || 'Unknown Error' : null
  const queuedEmbedLIds = tasksData?.queuedEmbedLIds ?? []
  const isMetadataEmbedQueued = queuedEmbedLIds.includes(libraryItemId)
  const encodeOptions = encodeTask?.data?.encodeOptions as Partial<EncodingOptions> | undefined
  const encodeTaskHasEncodingOptions = isM4BTool && !!encodeOptions && Object.keys(encodeOptions).length > 0
  // Legacy `init`: the running task's options, read once at mount and only when it opened on the M4B tool; a started encode replaces them.
  const [encodingOptions, setEncodingOptions] = useState<EncodingOptions>(() => {
    const initial = encodeTaskHasEncodingOptions ? encodeOptions : undefined
    return { bitrate: initial?.bitrate || '128k', channels: initial?.channels || '2', codec: initial?.codec || 'aac' }
  })

  // Legacy `task` watcher (and `init`): processing follows the selected tool's task while there is one.
  useEffect(() => {
    if (task) setProcessing(!task.isFinished)
  }, [task])

  // Legacy `${id}_updated` listener: the global socket handler replaces the item; the preview is fetched again.
  useSocketEvent('item_updated', (item) => {
    if (item.id === libraryItemId) void refetchMetadataObject()
  })

  const selectedToolUpdated = (value: Tool) => {
    setSelectedTool(value)
    // Legacy `replaceState(pathname?tool=…)`: other query keys and the hash go.
    void navigate({ to: pathname, search: { tool: value } as never, replace: true })
  }

  const cancelEncodeClick = async () => {
    setIsCancelingEncode(true)
    try {
      await api.delete(`/api/tools/item/${libraryItemId}/encode-m4b`)
      toast.success(strings.ToastEncodeCancelSucces)
    } catch (error) {
      console.error('Failed to cancel encode', error)
      toast.error(strings.ToastEncodeCancelFailed)
    } finally {
      setIsCancelingEncode(false)
    }
  }

  const encodeM4bClick = async () => {
    const options = encoderOptionsCard.current?.getEncodingOptions()
    if (!options) return
    setEncodingOptions(options)
    const queryParams = new URLSearchParams(Object.entries(options).map(([k, v]) => [k, String(v)]))
    setProcessing(true)
    try {
      await api.post(`/api/tools/item/${libraryItemId}/encode-m4b?${queryParams.toString()}`)
      console.log('Ab m4b merge started')
    } catch (error) {
      const errorMsg = error instanceof ApiError ? error.data || 'Unknown Error' : 'Unknown Error'
      toast.error(String(errorMsg))
      setProcessing(false)
    }
  }

  const updateAudioFileMetadata = async () => {
    setProcessing(true)
    try {
      await api.post(`/api/tools/item/${libraryItemId}/embed-metadata?backup=${shouldBackupAudioFiles ? 1 : 0}`)
      console.log('Audio metadata encode started')
    } catch (error) {
      console.error('Audio metadata encode failed', error)
      setProcessing(false)
    }
  }

  const embedClick = () => {
    useUiStore.getState().showConfirm({
      message: getString('MessageConfirmEmbedMetadataInAudioFiles', [audioFiles.length]),
      callback: (confirmed) => {
        if (confirmed) void updateAudioFileMetadata()
      },
      type: 'yesNo'
    })
  }

  const toggleBackupAudioFiles = (value: boolean) => {
    setShouldBackupAudioFiles(value)
    localStorage.setItem('embedMetadataShouldBackup', value ? '1' : '0')
  }

  const star = <span className="material-symbols text-base text-warning pt-1">star</span>
  const availableTools = [
    { value: 'embed' as const, text: strings.LabelToolsEmbedMetadata },
    { value: 'm4b' as const, text: strings.LabelToolsM4bEncoder }
  ]

  return (
    <div id="page-wrapper" className={`bg-bg page p-8 overflow-auto relative ${streaming ? 'streaming' : ''}`}>
      <div className="flex items-center justify-center mb-6">
        <div className="w-full max-w-2xl">
          <div className="flex items-center mb-4">
            <Link to="/item/$id" params={{ id: libraryItemId }} className="hover:underline">
              <h1 className="text-lg lg:text-xl">{media.metadata.title}</h1>
            </Link>
            <button className="w-7 h-7 flex items-center justify-center mx-4 hover:scale-110 duration-100 transform text-gray-200 hover:text-white" onClick={() => useUiStore.getState().openGlobalModal({ kind: 'editItem', libraryItem })}>
              <span className="material-symbols text-base">edit</span>
            </button>
          </div>
        </div>
        <div className="w-full max-w-2xl">
          <div className="flex justify-end">
            <Dropdown value={selectedTool} items={availableTools} disabled={processing} className="max-w-sm" onChange={selectedToolUpdated} />
          </div>
        </div>
      </div>

      <div className="flex justify-center mb-2">
        <div className="w-full max-w-2xl">
          <p className="text-lg">{strings.HeaderMetadataToEmbed}</p>
        </div>
        <div className="w-full max-w-2xl"></div>
      </div>

      <div className="flex justify-center flex-wrap lg:flex-nowrap gap-4">
        <div className="w-full max-w-2xl border border-white/10 bg-bg">
          <div className="flex py-2 px-4">
            <div className="w-28 min-w-28 text-xs font-semibold uppercase text-gray-200">{strings.LabelMetaTag}</div>
            <div className="grow text-xs font-semibold uppercase text-gray-200">{strings.LabelValue}</div>
          </div>
          <div className="w-full max-h-72 overflow-auto">
            {Object.entries(metadataObject ?? {}).map(([key, value], index) => (
              <div key={key} className={`flex py-1 px-4 text-sm ${index % 2 === 0 ? 'bg-primary/25' : ''}`}>
                <div className="w-28 min-w-28 font-semibold">{key}</div>
                <div className="grow">{displayValue(value)}</div>
              </div>
            ))}
          </div>
        </div>
        <div className="w-full max-w-2xl border border-white/10 bg-bg">
          <div className="flex py-2 px-4 bg-primary/25">
            <div className="grow text-xs font-semibold uppercase text-gray-200">{strings.LabelChapterTitle}</div>
            <div className="w-16 min-w-16 text-xs font-semibold uppercase text-gray-200">{strings.LabelStart}</div>
            <div className="w-16 min-w-16 text-xs font-semibold uppercase text-gray-200">{strings.LabelEnd}</div>
          </div>
          <div className="w-full max-h-72 overflow-auto">
            {!metadataChapters.length && <p className="py-5 text-center text-gray-200">{strings.MessageNoChapters}</p>}
            {metadataChapters.map((chapter, index) => (
              <div key={index} className={`flex py-1 px-4 text-sm ${index % 2 === 1 ? 'bg-primary/25' : ''}`}>
                <div className="grow font-semibold">{chapter.title}</div>
                <div className="w-16 min-w-16">{secondsToTimestamp(chapter.start)}</div>
                <div className="w-16 min-w-16">{secondsToTimestamp(chapter.end)}</div>
              </div>
            ))}
          </div>
        </div>
      </div>

      <div className="w-full h-px bg-white/10 my-8" />

      <div className="w-full max-w-4xl mx-auto">
        {isMetadataEmbedQueued ? (
          <Alert type="warning" className="mb-4">
            <p className="text-lg">{getString('MessageEmbedQueue', [queuedEmbedLIds.length])}</p>
          </Alert>
        ) : isEmbedTool ? (
          <div className="w-full flex justify-end items-center mb-4">
            {!isTaskFinished && <Checkbox value={shouldBackupAudioFiles} onChange={toggleBackupAudioFiles} disabled={processing} label={strings.LabelBackupAudioFiles} medium checkboxBg="bg" labelClass="pl-2 text-base md:text-lg" />}

            <div className="grow" />

            {!isTaskFinished ? (
              <Btn color="bg-primary" loading={processing} progress={progress} onClick={(e) => (e.stopPropagation(), embedClick())}>
                {strings.ButtonStartMetadataEmbed}
              </Btn>
            ) : taskFailed ? (
              <p className="text-error text-lg font-semibold">
                {strings.MessageEmbedFailed} {taskError}
              </p>
            ) : (
              <p className="text-success text-lg font-semibold">{strings.MessageEmbedFinished}</p>
            )}
          </div>
        ) : (
          <div className="w-full flex items-center mb-4">
            <div className="grow" />

            {!isTaskFinished && processing && (
              <Btn color="bg-error" loading={isCancelingEncode} className="mr-2" onClick={(e) => (e.stopPropagation(), void cancelEncodeClick())}>
                {strings.ButtonCancelEncode}
              </Btn>
            )}
            {!isTaskFinished ? (
              <Btn color="bg-primary" loading={processing} progress={progress} onClick={(e) => (e.stopPropagation(), void encodeM4bClick())}>
                {strings.ButtonStartM4BEncode}
              </Btn>
            ) : taskFailed ? (
              <p className="text-error text-lg font-semibold">
                {strings.MessageM4BFailed} {taskError}
              </p>
            ) : (
              <p className="text-success text-lg font-semibold">{strings.MessageM4BFinished}</p>
            )}
          </div>
        )}

        {encodeTaskHasEncodingOptions ? (
          <div className="mb-4 pb-4 border-b border-white/10">
            <div className="flex flex-wrap -mx-2">
              <TextInputWithLabel value={encodingOptions.bitrate} readonly label={strings.LabelAudioBitrate} className="m-2 max-w-40" />
              <TextInputWithLabel value={encodingOptions.channels} readonly label={strings.LabelAudioChannels} className="m-2 max-w-40" />
              <TextInputWithLabel value={encodingOptions.codec} readonly label={strings.LabelAudioCodec} className="m-2 max-w-40" />
            </div>
          </div>
        ) : (
          isM4BTool && (
            <div className="mb-4">
              <EncoderOptionsCard ref={encoderOptionsCard} audioTracks={audioFiles} disabled={processing || isTaskFinished} />
            </div>
          )
        )}

        <div className="mb-4">
          {isEmbedTool ? (
            <div className="flex items-start mb-2">
              {star}
              <p className="text-gray-200 ml-2">{strings.LabelEncodingInfoEmbedded}</p>
            </div>
          ) : (
            <div className="flex items-start mb-2">
              {star}
              <p className="text-gray-200 ml-2">
                {strings.LabelEncodingFinishedM4B} <span className="rounded-md bg-neutral-600 text-sm text-white py-0.5 px-1 font-mono">.../{libraryItem.relPath}/</span>.
              </p>
            </div>
          )}

          {(shouldBackupAudioFiles || isM4BTool) && (
            <div className="flex items-start mb-2">
              {star}
              <p className="text-gray-200 ml-2">
                {strings.LabelEncodingBackupLocation} <span className="rounded-md bg-neutral-600 text-sm text-white py-0.5 px-1 font-mono">/metadata/cache/items/{libraryItemId}/</span>. {strings.LabelEncodingClearItemCache}
              </p>
            </div>
          )}
          {isEmbedTool && audioFiles.length > 1 && (
            <div className="flex items-start mb-2">
              {star}
              <p className="text-gray-200 ml-2">{strings.LabelEncodingChaptersNotEmbedded}</p>
            </div>
          )}
          {isM4BTool && (
            <div className="flex items-start mb-2">
              {star}
              <p className="text-gray-200 ml-2">{strings.LabelEncodingTimeWarning}</p>
            </div>
          )}
          {isM4BTool && (
            <div className="flex items-start mb-2">
              {star}
              <p className="text-gray-200 ml-2">{strings.LabelEncodingWatcherDisabled}</p>
            </div>
          )}
          <div className="flex items-start mb-2">
            {star}
            <p className="text-gray-200 ml-2">{strings.LabelEncodingStartedNavigation}</p>
          </div>
        </div>
      </div>

      <div className="w-full max-w-4xl mx-auto">
        <p className="mb-2 font-semibold">{strings.HeaderAudioTracks}</p>
        <div className="w-full mx-auto border border-white/10 bg-bg">
          <div className="flex py-2 px-4 bg-primary/25">
            <div className="w-10 text-xs font-semibold text-gray-200">#</div>
            <div className="grow text-xs font-semibold uppercase text-gray-200">{strings.LabelFilename}</div>
            <div className="w-20 text-xs font-semibold uppercase text-gray-200 hidden lg:block">{strings.LabelChannels}</div>
            <div className="w-16 text-xs font-semibold uppercase text-gray-200 hidden md:block">{strings.LabelCodec}</div>
            <div className="w-16 text-xs font-semibold uppercase text-gray-200 hidden md:block">{strings.LabelBitrate}</div>
            <div className="w-16 text-xs font-semibold uppercase text-gray-200">{strings.LabelSize}</div>
            <div className="w-24"></div>
          </div>
          {audioFiles.map((file) => (
            <div key={file.index} className={`flex py-2 px-4 text-xs sm:text-sm ${file.index % 2 === 0 ? 'bg-primary/25' : ''}`}>
              <div className="w-10 min-w-10">{file.index}</div>
              <div className="grow">{file.metadata.filename}</div>
              <div className="w-20 min-w-20 text-gray-200 hidden lg:block">
                {file.channels || 'unknown'} ({file.channelLayout || 'unknown'})
              </div>
              <div className="w-16 min-w-16 text-gray-200 hidden md:block">{file.codec || 'unknown'}</div>
              <div className="w-16 min-w-16 text-gray-200 hidden md:block">{bytesPretty(file.bitRate || 0, 0)}</div>
              <div className="w-16 min-w-16 text-gray-200">{bytesPretty(file.metadata.size)}</div>
              <div className="w-24 min-w-24">
                <div className="flex justify-center">
                  {audioFilesFinished[file.ino] ? (
                    <span className="material-symbols text-xl text-success leading-none">check_circle</span>
                  ) : audioFilesEncoding[file.ino] ? (
                    <div>
                      <span className="font-mono text-success leading-none">{audioFilesEncoding[file.ino]}</span>
                    </div>
                  ) : null}
                </div>
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}
