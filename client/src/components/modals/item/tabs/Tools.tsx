import { quickEmbedMetadata } from '@/api/item-edit'
import { useTasks } from '@/api/tasks'
import type { ItemEditTabProps } from '@/lib/item-edit'
import { getString, useStrings } from '@/lib/i18n'
import { useUiStore } from '@/stores/ui'
import { Btn } from '../../../ui/Btn'
import { Alert } from '../../../widgets/Alert'

/** Legacy `modals/item/tabs/Tools.vue` (books, admin). */
export function Tools({ libraryItem }: ItemEditTabProps) {
  const strings = useStrings()
  const tasksData = useTasks().data
  const libraryItemId = libraryItem.id
  const mediaTracks = ((libraryItem.media as { tracks?: unknown[] }).tracks || []) as unknown[]
  const queuedEmbedLIds = tasksData?.queuedEmbedLIds || []
  const isMetadataEmbedQueued = queuedEmbedLIds.some((lid) => lid === libraryItemId)
  const embedTask = (tasksData?.tasks || []).find((t) => t.data?.libraryItemId === libraryItemId && t.action === 'embed-metadata')
  const isEmbedTaskRunning = !!embedTask && !embedTask.isFinished

  const quickEmbed = () => {
    useUiStore.getState().showConfirm({
      message: strings.MessageConfirmQuickEmbed,
      allowHtml: true,
      callback: (confirmed) => {
        if (!confirmed) return
        quickEmbedMetadata(libraryItemId)
          .then(() => console.log('Audio metadata encode started'))
          .catch((error) => console.error('Audio metadata encode failed', error))
      },
      type: 'yesNo'
    })
  }

  return (
    <div className="w-full h-full overflow-hidden overflow-y-auto px-4 py-6">
      <p className="text-xl font-semibold mb-2">{strings.HeaderAudiobookTools}</p>

      {/* Merge to m4b */}
      {mediaTracks.length > 0 && (
        <div className="w-full border border-black-200 p-4 my-8">
          <div className="flex flex-wrap items-center">
            <div>
              <p className="text-lg">{strings.LabelToolsMakeM4b}</p>
              <p className="max-w-sm text-sm pt-2 text-gray-300">{strings.LabelToolsMakeM4bDescription}</p>
            </div>
            <div className="grow" />
            <div>
              <Btn to={`/audiobook/${libraryItemId}/manage?tool=m4b`} className="flex items-center">
                {strings.ButtonOpenManager}
                <span className="material-symbols text-lg ml-2">launch</span>
              </Btn>
            </div>
          </div>
        </div>
      )}

      {/* Embed Metadata */}
      {mediaTracks.length > 0 && (
        <div className="w-full border border-black-200 p-4 my-8">
          <div className="flex items-center">
            <div>
              <p className="text-lg">{strings.LabelToolsEmbedMetadata}</p>
              <p className="max-w-sm text-sm pt-2 text-gray-300">{strings.LabelToolsEmbedMetadataDescription}</p>
            </div>
            <div className="grow" />
            <div>
              <Btn to={`/audiobook/${libraryItemId}/manage?tool=embed`} className="flex items-center">
                {strings.ButtonOpenManager}
                <span className="material-symbols text-lg ml-2">launch</span>
              </Btn>
              {!isMetadataEmbedQueued && !isEmbedTaskRunning && (
                <Btn className="w-full mt-4" small onClick={(e) => (e.stopPropagation(), quickEmbed())}>
                  {strings.ButtonQuickEmbed}
                </Btn>
              )}
            </div>
          </div>

          {/* queued alert */}
          {isMetadataEmbedQueued && (
            <Alert type="warning" className="mt-4">
              <p className="text-lg">{getString('MessageQuickEmbedQueue', [queuedEmbedLIds.length])}</p>
            </Alert>
          )}

          {/* processing alert */}
          {isEmbedTaskRunning && (
            <Alert type="warning" className="mt-4">
              <p className="text-lg">{strings.MessageQuickEmbedInProgress}</p>
            </Alert>
          )}
        </div>
      )}

      {!mediaTracks.length && <p className="text-lg text-center my-8">{strings.MessageNoAudioTracks}</p>}
    </div>
  )
}
