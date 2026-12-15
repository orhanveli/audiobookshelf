import { apiErrorText } from '@/lib/http'
import { useEffect, useState } from 'react'
import { useCurrentLibrary } from '@/api/libraries'
import { createPodcastsFromOpml } from '@/api/podcasts'
import type { OpmlFeed } from '@/api/types/podcasts'
import { useStrings } from '@/lib/i18n'
import { toast } from '@/lib/toast'
import { Btn } from '../../ui/Btn'
import { Checkbox } from '../../ui/Checkbox'
import { Dropdown } from '../../ui/Dropdown'
import { Modal } from '../Modal'

/** Legacy `components/modals/podcast/OpmlFeedsModal.vue`: add every feed of a parsed OPML file to a folder. */
export function OpmlFeedsModal({ open, onOpenChange, feeds }: { open: boolean; onOpenChange: (open: boolean) => void; feeds: OpmlFeed[] }) {
  const strings = useStrings()
  const currentLibrary = useCurrentLibrary()
  const folderItems = (currentLibrary?.folders || []).map((fold) => ({ value: fold.id, text: fold.fullPath }))
  const [processing, setProcessing] = useState(false)
  const [selectedFolderId, setSelectedFolderId] = useState<string | null>(null)
  const [autoDownloadEpisodes, setAutoDownloadEpisodes] = useState(false)
  const title = 'OPML Feeds'

  // Legacy `init` on open.
  useEffect(() => {
    if (open && folderItems[0]) setSelectedFolderId(folderItems[0].value)
  }, [open])

  const submit = () => {
    if (!currentLibrary) return
    setProcessing(true)
    const payload = { feeds: feeds.map((f) => f.feedUrl), folderId: selectedFolderId, libraryId: currentLibrary.id, autoDownloadEpisodes }
    createPodcastsFromOpml(payload)
      .then(() => onOpenChange(false))
      .catch((error: unknown) => {
        console.error('Failed to create podcast', payload, error)
        toast.error(apiErrorText(error) || strings.ToastPodcastCreateFailed)
      })
      .finally(() => setProcessing(false))
  }

  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      name="opml-feeds-modal"
      title={title}
      width={1000}
      height="unset"
      processing={processing}
      outerContent={
        <div className="absolute top-0 left-0 p-5 w-2/3 overflow-hidden">
          <p className="text-3xl text-white truncate">{title}</p>
        </div>
      }
    >
      <div className="p-4 w-full text-sm py-2 rounded-lg bg-bg shadow-lg border border-black-300 relative overflow-hidden">
        <div className="w-full p-4">
          <div className="flex items-center -mx-2 mb-2">
            <div className="w-full md:w-2/3 p-2">
              <Dropdown value={selectedFolderId} onChange={setSelectedFolderId} items={folderItems} disabled={processing} label={strings.LabelFolder} />
            </div>
            <div className="w-full md:w-1/3 p-2 pt-6">
              <Checkbox value={autoDownloadEpisodes} onChange={setAutoDownloadEpisodes} label={strings.LabelAutoDownloadEpisodes} checkboxBg="primary" borderColor="gray-600" labelClass="text-sm font-semibold pl-2" />
            </div>
          </div>

          <p className="text-lg font-semibold mb-1">{strings.HeaderPodcastsToAdd}</p>
          <p className="text-sm text-gray-300 mb-4">{strings.MessageOpmlPreviewNote}</p>

          <div className="w-full overflow-y-auto" style={{ maxHeight: '50vh' }}>
            {feeds.map((feed, index) => (
              <div key={index} className="py-1 flex items-center">
                <p className="text-lg font-semibold">{index + 1}.</p>
                <div className="pl-2">
                  {feed.title && <p className="text-sm font-semibold">{feed.title}</p>}
                  <p className="text-xs text-gray-400">{feed.feedUrl}</p>
                </div>
              </div>
            ))}
          </div>
        </div>
        <div className="flex items-center py-4">
          <div className="grow" />
          <Btn color="bg-success" onClick={submit}>
            {strings.ButtonAddPodcasts}
          </Btn>
        </div>
      </div>
    </Modal>
  )
}
