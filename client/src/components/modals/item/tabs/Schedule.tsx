import { useRef, useState } from 'react'
import { updateItemMedia } from '@/api/item-edit'
import type { PodcastMedia } from '@/api/types/library-item'
import { errorText, type ItemEditTabProps } from '@/lib/item-edit'
import { useStrings } from '@/lib/i18n'
import { toast } from '@/lib/toast'
import { Btn } from '../../../ui/Btn'
import { Checkbox } from '../../../ui/Checkbox'
import { TextInput } from '../../../ui/TextInput'
import { Tooltip } from '../../../ui/Tooltip'
import { Alert } from '../../../widgets/Alert'
import { CronExpressionBuilder, type CronExpressionBuilderHandle } from '../../../widgets/CronExpressionBuilder'

interface ScheduleForm {
  enableAutoDownloadEpisodes: boolean
  cronExpression: string | null
  newMaxEpisodesToKeep: string | number
  newMaxNewEpisodesToDownload: string | number
}

const initForm = (media: Partial<PodcastMedia>): ScheduleForm => ({
  enableAutoDownloadEpisodes: !!media.autoDownloadEpisodes,
  cronExpression: media.autoDownloadSchedule ?? null,
  newMaxEpisodesToKeep: media.maxEpisodesToKeep ?? 0,
  newMaxNewEpisodesToDownload: media.maxNewEpisodesToDownload ?? 0
})

/** Legacy `isNaN(v) || v < 0 ? 0 : Number(v)` on the number inputs' change. */
const cleanCount = (v: string | number) => (isNaN(Number(v)) || Number(v) < 0 ? 0 : Number(v))

/** Legacy `modals/item/tabs/Schedule.vue` (podcasts, admin). */
export function Schedule({ libraryItem, setProcessing }: ItemEditTabProps) {
  const strings = useStrings()
  const media = libraryItem.media as Partial<PodcastMedia>
  const feedUrl = media.metadata?.feedUrl
  const autoDownloadEpisodes = !!media.autoDownloadEpisodes
  const [initFor, setInitFor] = useState(libraryItem)
  const [form, setForm] = useState(() => initForm(media))
  if (initFor !== libraryItem) {
    setInitFor(libraryItem)
    setForm(initForm(media))
  }
  const cronRef = useRef<CronExpressionBuilderHandle>(null)
  const set = (patch: Partial<ScheduleForm>) => setForm((f) => ({ ...f, ...patch }))

  const isUpdated = media.autoDownloadSchedule !== form.cronExpression || autoDownloadEpisodes !== form.enableAutoDownloadEpisodes || media.maxEpisodesToKeep !== Number(form.newMaxEpisodesToKeep) || media.maxNewEpisodesToDownload !== Number(form.newMaxNewEpisodesToDownload)

  const save = async () => {
    // If custom expression input is focused then unfocus it instead of submitting
    if (cronRef.current?.checkBlurExpressionInput()) return

    const updatePayload: Record<string, unknown> = { autoDownloadEpisodes: form.enableAutoDownloadEpisodes }
    if (form.enableAutoDownloadEpisodes) updatePayload.autoDownloadSchedule = form.cronExpression
    const maxEpisodesToKeep = Number(form.newMaxEpisodesToKeep)
    if (maxEpisodesToKeep !== media.maxEpisodesToKeep) updatePayload.maxEpisodesToKeep = maxEpisodesToKeep
    const maxNewEpisodesToDownload = Number(form.newMaxNewEpisodesToDownload)
    if (maxNewEpisodesToDownload !== media.maxNewEpisodesToDownload) updatePayload.maxNewEpisodesToDownload = maxNewEpisodesToDownload
    set({ newMaxEpisodesToKeep: maxEpisodesToKeep, newMaxNewEpisodesToDownload: maxNewEpisodesToDownload })

    setProcessing(true)
    const updateResult = await updateItemMedia(libraryItem.id, updatePayload).catch((error) => {
      console.error('Failed to update', error)
      toast.error(errorText(error) || strings.ToastFailedToUpdate)
      return false as const
    })
    setProcessing(false)
    if (updateResult) {
      if (updateResult.updated) toast.success(strings.ToastItemDetailsUpdateSuccess)
      else toast.info(strings.MessageNoUpdatesWereNecessary)
    }
  }

  return (
    <div className="w-full h-full relative">
      <div id="scheduleWrapper" className="w-full overflow-y-auto px-2 py-4 md:px-6 md:py-6" style={{ height: 'calc(100% - 80px)', maxHeight: 'calc(100% - 80px)' }}>
        {!feedUrl && (
          <Alert type="warning" className="text-base mb-4">
            {strings.ToastPodcastNoRssFeed}
          </Alert>
        )}
        {(feedUrl || autoDownloadEpisodes) && (
          <>
            <div className="flex items-center justify-between mb-4">
              <p className="text-base md:text-xl font-semibold">{strings.HeaderScheduleEpisodeDownloads}</p>
              <Checkbox value={form.enableAutoDownloadEpisodes} onChange={(v) => set({ enableAutoDownloadEpisodes: v })} label={strings.LabelEnable} medium checkboxBg="bg" labelClass="pl-2 text-base md:text-lg" />
            </div>

            {form.enableAutoDownloadEpisodes && (
              <>
                <div className="flex items-center py-2">
                  <TextInput type="number" value={form.newMaxEpisodesToKeep} onChange={(v) => set({ newMaxEpisodesToKeep: v })} onCommit={(v) => set({ newMaxEpisodesToKeep: cleanCount(v) })} noSpinner paddingX={1} textCenter className="w-10 text-base" />
                  <Tooltip text={strings.LabelMaxEpisodesToKeepHelp}>
                    <p className="pl-4 text-base">
                      {strings.LabelMaxEpisodesToKeep}
                      <span className="material-symbols icon-text">info</span>
                    </p>
                  </Tooltip>
                </div>
                <div className="flex items-center py-2">
                  <TextInput type="number" value={form.newMaxNewEpisodesToDownload} onChange={(v) => set({ newMaxNewEpisodesToDownload: v })} onCommit={(v) => set({ newMaxNewEpisodesToDownload: cleanCount(v) })} noSpinner paddingX={1} textCenter className="w-10 text-base" />
                  <Tooltip text={strings.LabelUseZeroForUnlimited}>
                    <p className="pl-4 text-base">
                      {strings.LabelMaxEpisodesToDownloadPerCheck}
                      <span className="material-symbols icon-text">info</span>
                    </p>
                  </Tooltip>
                </div>
                <CronExpressionBuilder ref={cronRef} value={form.cronExpression} onChange={(cronExpression) => set({ cronExpression })} />
              </>
            )}
          </>
        )}
      </div>

      {(feedUrl || autoDownloadEpisodes) && (
        <div className="absolute bottom-0 left-0 w-full py-2 md:py-4 bg-bg border-t border-white/5">
          <div className="flex items-center px-2 md:px-4">
            <div className="grow" />
            <Btn onClick={() => void save()} disabled={!isUpdated} color={isUpdated ? 'bg-success' : 'bg-primary'} className="mx-2">
              {isUpdated ? strings.ButtonSave : strings.MessageNoUpdatesWereNecessary}
            </Btn>
          </div>
        </div>
      )}
    </div>
  )
}
