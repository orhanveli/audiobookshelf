import { apiErrorText } from '@/lib/http'
import { useEffect, useState } from 'react'
import { removeEpisode } from '@/api/podcasts'
import type { LibraryItem, PodcastEpisode } from '@/api/types/library-item'
import { getString, useStrings } from '@/lib/i18n'
import { toast } from '@/lib/toast'
import { Btn } from '../../ui/Btn'
import { Checkbox } from '../../ui/Checkbox'
import { Modal } from '../Modal'

export interface RemoveEpisodeProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  libraryItem: LibraryItem
  episodes: PodcastEpisode[]
  /** Legacy `@clearSelected`. */
  onClearSelected?: () => void
}

/** Legacy `components/modals/podcast/RemoveEpisode.vue`: remove (or hard delete) one or more episodes, one request each. */
export function RemoveEpisode({ open, onOpenChange, libraryItem, episodes, onClearSelected }: RemoveEpisodeProps) {
  const strings = useStrings()
  const [hardDeleteFile, setHardDeleteFile] = useState(false)
  const [processing, setProcessing] = useState(false)

  useEffect(() => {
    if (open) setHardDeleteFile(false)
  }, [open])

  const episode = episodes.length === 1 ? episodes[0] : null
  const title = episodes.length > 1 ? getString('HeaderRemoveEpisodes', [episodes.length]) : strings.HeaderRemoveEpisode

  const submit = async () => {
    setProcessing(true)
    for (const ep of episodes) {
      const success = await removeEpisode(libraryItem.id, ep.id, hardDeleteFile)
        .then(() => true)
        .catch((error: unknown) => {
          console.error('Failed to remove episode', error)
          toast.error(apiErrorText(error) || 'Failed to remove episode')
          return false
        })
      if (!success) break
    }
    setProcessing(false)
    onOpenChange(false)
    onClearSelected?.()
  }

  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      name="podcast-episode-remove-modal"
      title={title}
      width={500}
      height="unset"
      processing={processing}
      outerContent={
        <div className="absolute top-0 left-0 p-5 w-2/3 overflow-hidden">
          <p className="text-3xl text-white truncate">{title}</p>
        </div>
      }
    >
      <div className="px-8 py-6 w-full text-sm rounded-lg bg-bg shadow-lg border border-black-300 relative overflow-hidden">
        <div className="mb-4">
          {episode ? <p className="text-lg text-gray-200 mb-4">{getString('MessageConfirmRemoveEpisode', [episode.title])}</p> : <p className="text-lg text-gray-200 mb-4">{getString('MessageConfirmRemoveEpisodes', [episodes.length])}</p>}
          <p className="text-xs font-semibold text-warning/90">{strings.MessageConfirmRemoveEpisodeNote}</p>
        </div>
        <div className="flex justify-between items-center pt-4">
          <Checkbox value={hardDeleteFile} onChange={setHardDeleteFile} label={strings.LabelHardDeleteFile} checkColor="error" checkboxBg="bg" small labelClass="text-base text-gray-200 pl-3" />
          <Btn onClick={() => void submit()}>{hardDeleteFile ? strings.ButtonDelete : strings.ButtonRemove}</Btn>
        </div>
      </div>
    </Modal>
  )
}
