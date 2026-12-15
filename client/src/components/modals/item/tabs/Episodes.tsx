import { apiErrorText } from '@/lib/http'
import { useState } from 'react'
import { checkNewEpisodes, updateItemMedia } from '@/api/item-edit'
import type { PodcastMedia } from '@/api/types/library-item'
import { bytesPretty, formatDate, secondsToTimestamp } from '@/lib/format'
import { type ItemEditTabProps } from '@/lib/item-edit'
import { getString, useStrings } from '@/lib/i18n'
import { isAdminOrUp } from '@/lib/permissions'
import { toast } from '@/lib/toast'
import { useSession } from '@/stores/session'
import { Btn } from '../../../ui/Btn'
import { TextInputWithLabel } from '../../../ui/TextInputWithLabel'
import { Tooltip } from '../../../ui/Tooltip'

/** Legacy `modals/item/tabs/Episodes.vue`: the list plus check-and-download (P4-R19: its only PATCH is `lastEpisodeCheck`). */
export function Episodes({ libraryItem }: ItemEditTabProps) {
  const strings = useStrings()
  const userIsAdminOrUp = useSession((s) => isAdminOrUp(s.user))
  const media = libraryItem.media as Partial<PodcastMedia>
  const lastEpisodeCheck = media.lastEpisodeCheck
  const episodes = media.episodes || []
  const [checkingNewEpisodes, setCheckingNewEpisodes] = useState(false)
  const [lastEpisodeCheckInput, setLastEpisodeCheckInput] = useState<string | null>(null)
  const [maxEpisodesToDownload, setMaxEpisodesToDownload] = useState<string | number>(3)

  // Legacy `mounted` and the `lastEpisodeCheck` watcher (which skips a falsy value).
  const [seenCheck, setSeenCheck] = useState<number | undefined>(undefined)
  if (seenCheck !== lastEpisodeCheck && (lastEpisodeCheck || seenCheck === undefined)) {
    setSeenCheck(lastEpisodeCheck)
    setLastEpisodeCheckInput(lastEpisodeCheck ? formatDate(lastEpisodeCheck, "yyyy-MM-dd'T'HH:mm") : null)
  }

  const checkForNewEpisodes = async () => {
    if (Number(maxEpisodesToDownload) < 0) {
      setMaxEpisodesToDownload(3)
      toast.error(strings.ToastInvalidMaxEpisodesToDownload)
      return
    }
    setCheckingNewEpisodes(true)
    const newLastEpisodeCheck = new Date(lastEpisodeCheckInput as string).valueOf()

    // If last episode check changed then update it first
    if (newLastEpisodeCheck && newLastEpisodeCheck !== lastEpisodeCheck) {
      await updateItemMedia(libraryItem.id, { lastEpisodeCheck: newLastEpisodeCheck }).catch((error) => {
        console.error('Failed to update', error)
        return false
      })
    } else if (!newLastEpisodeCheck) {
      toast.error(strings.ToastDateTimeInvalidOrIncomplete)
      setCheckingNewEpisodes(false)
      return
    }

    checkNewEpisodes(libraryItem.id, maxEpisodesToDownload)
      .then((response) => {
        if (response.episodes?.length) toast.success(getString('ToastNewEpisodesFound', [response.episodes.length]))
        else toast.info(strings.ToastNoNewEpisodesFound)
      })
      .catch((error) => {
        console.error('Failed', error)
        toast.error(apiErrorText(error, 'Unknown Error'))
      })
      .finally(() => setCheckingNewEpisodes(false))
  }

  return (
    <div className="w-full h-full overflow-y-auto overflow-x-hidden px-4 py-6">
      <div className="w-full mb-4">
        {userIsAdminOrUp && (
          <div className="flex items-end justify-end mb-4">
            <TextInputWithLabel value={lastEpisodeCheckInput} onChange={setLastEpisodeCheckInput} disabled={checkingNewEpisodes} type="datetime-local" label={strings.LabelLookForNewEpisodesAfterDate} className="max-w-xs mr-2" />
            {/* Legacy passes `w-16`, but its root's `w-full` wins in the legacy CSS: the field is full width. */}
            <TextInputWithLabel value={maxEpisodesToDownload} onChange={setMaxEpisodesToDownload} disabled={checkingNewEpisodes} type="number" label={strings.LabelLimit} className="mr-2" inputClass="h-10">
              <div className="flex -mb-0.5">
                <p className={`px-1 text-sm font-semibold ${checkingNewEpisodes ? 'text-gray-400' : ''}`}>{strings.LabelLimit}</p>
                <Tooltip html direction="top" text={strings.LabelMaxEpisodesToDownload}>
                  <span className="material-symbols text-base">info</span>
                </Tooltip>
              </div>
            </TextInputWithLabel>
            <Btn loading={checkingNewEpisodes} onClick={() => void checkForNewEpisodes()}>
              {strings.ButtonCheckAndDownloadNewEpisodes}
            </Btn>
          </div>
        )}

        {episodes.length > 0 && (
          <div className="w-full p-4 bg-primary">
            <p>{strings.HeaderEpisodes}</p>
          </div>
        )}
        {!episodes.length ? (
          <div className="flex my-4 text-center justify-center text-xl">{strings.MessageNoEpisodes}</div>
        ) : (
          <table className="text-sm tracksTable">
            <tbody>
              <tr>
                <th className="text-center w-20 min-w-20">{strings.LabelEpisode}</th>
                <th className="text-left">{strings.LabelEpisodeTitle}</th>
                {/* Legacy `$strings.LabelEpisodeDuration` / `LabelEpisodeSize` are not in the strings files: empty headers (ledger row). */}
                <th className="text-center w-28"></th>
                <th className="text-center w-28"></th>
              </tr>
              {episodes.map((episode) => (
                <tr key={episode.id}>
                  <td className="text-center w-20 min-w-20">
                    <p>{episode.episode}</p>
                  </td>
                  <td dir="auto">{episode.title}</td>
                  <td className="font-mono text-center">{secondsToTimestamp(episode.duration ?? 0)}</td>
                  <td className="font-mono text-center">{bytesPretty(episode.size ?? 0)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  )
}
