import { useState } from 'react'
import type { OpenFeedResponse } from '@/api/types/item-page'
import type { RssFeed } from '@/api/types/misc'
import { routerBasePath } from '@/config'
import { ApiError, api } from '@/lib/http'
import { supplant, useStrings } from '@/lib/i18n'
import { isAdminOrUp } from '@/lib/permissions'
import { sanitizeSlug } from '@/lib/sanitize'
import { toast } from '@/lib/toast'
import { useSession } from '@/stores/session'
import { useUiStore } from '@/stores/ui'
import { Btn } from '../../ui/Btn'
import { TextInput } from '../../ui/TextInput'
import { TextInputWithLabel } from '../../ui/TextInputWithLabel'
import { RssFeedMetadataBuilder, type RssFeedMetadataDetails } from '../../widgets/RssFeedMetadataBuilder'
import { Modal } from '../Modal'

/**
 * Legacy `components/modals/rssfeed/OpenCloseModal.vue`. Mounted once by GlobalModals; open it with
 * `openGlobalModal({ kind: 'rssFeed', entity: { id, name, type, feed, hasEpisodesWithoutPubDate } })` (`type` is the
 * `/api/feeds/<type>/<id>/open` segment). Shows the open feed's URL and details, or opens a new one; admins close it.
 */
export function OpenCloseModal() {
  const strings = useStrings()
  const slot = useUiStore((s) => s.modals.rssFeed)
  const userIsAdminOrUp = useSession((s) => isAdminOrUp(s.user))
  const [processing, setProcessing] = useState(false)
  const [newFeedSlug, setNewFeedSlug] = useState('')
  const [currentFeed, setCurrentFeed] = useState<RssFeed | null>(null)
  // Kept between openings, like legacy's always-mounted modal.
  const [metadataDetails, setMetadataDetails] = useState<RssFeedMetadataDetails>({ preventIndexing: true, ownerName: '', ownerEmail: '' })
  const [openedFor, setOpenedFor] = useState<typeof slot>(undefined)

  // Legacy `init()` on show
  if (slot !== openedFor) {
    setOpenedFor(slot)
    if (slot?.entity.id) {
      setNewFeedSlug(slot.entity.id)
      setCurrentFeed(slot.entity.feed ?? null)
    }
  }

  const entity = slot?.entity
  const close = () => useUiStore.getState().closeGlobalModal('rssFeed')
  const feedUrl = currentFeed ? `${window.origin}${routerBasePath}${currentFeed.feedUrl}` : ''
  const demoFeedUrl = `${window.origin}${routerBasePath}/feed/${newFeedSlug}`
  const isHttp = window.origin.startsWith('http://')
  const meta = currentFeed?.meta as { preventIndexing?: boolean; ownerName?: string | null; ownerEmail?: string | null } | undefined

  const openFeed = () => {
    if (!entity) return
    if (!newFeedSlug) {
      toast.error(strings.ToastSlugRequired)
      return
    }
    const sanitized = sanitizeSlug(newFeedSlug)
    if (newFeedSlug !== sanitized) {
      setNewFeedSlug(sanitized)
      toast.warning(strings.ToastSlugMustChange)
      return
    }
    setProcessing(true)
    const payload = { serverAddress: window.origin, slug: newFeedSlug, metadataDetails }
    console.log('Payload', payload)
    api
      .post<OpenFeedResponse>(`/api/feeds/${entity.type}/${entity.id}/open`, payload)
      .then((data) => {
        console.log('Opened RSS Feed', data)
        setCurrentFeed(data.feed)
      })
      .catch((error: unknown) => {
        console.error('Failed to open RSS Feed', error)
        const errorMsg = error instanceof ApiError && typeof error.data === 'string' ? error.data : null
        toast.error(errorMsg || 'Failed to open RSS Feed')
      })
      .finally(() => setProcessing(false))
  }

  const closeFeed = () => {
    if (!currentFeed) return
    setProcessing(true)
    api
      .post(`/api/feeds/${currentFeed.id}/close`)
      .then(() => {
        toast.success(strings.ToastRSSFeedCloseSuccess)
        close()
      })
      .catch((error: unknown) => {
        console.error('Failed to close RSS feed', error)
        toast.error(strings.ToastRSSFeedCloseFailed)
      })
      .finally(() => setProcessing(false))
  }

  const title = entity?.name ?? ''
  const metaRow = (label: string, value: string) => (
    <div className="flex py-0.5">
      <div className="w-48">
        <span className="text-white/60 uppercase text-sm">{label}</span>
      </div>
      <div>{value}</div>
    </div>
  )

  return (
    <Modal
      open={!!slot}
      onOpenChange={(open) => !open && close()}
      name="rss-feed-modal"
      title={title || strings.HeaderOpenRSSFeed}
      width={600}
      height="unset"
      processing={processing}
      outerContent={
        <div className="absolute top-0 left-0 p-5 w-2/3 overflow-hidden">
          <p className="text-3xl text-white truncate">{title}</p>
        </div>
      }
    >
      <div className="px-8 py-6 w-full text-sm rounded-lg bg-bg shadow-lg border border-black-300 relative overflow-hidden">
        {currentFeed ? (
          <div className="w-full">
            <p className="text-lg font-semibold mb-4">{strings.HeaderRSSFeedIsOpen}</p>

            <div className="w-full relative">
              <TextInput value={feedUrl} readonly showCopy />
            </div>

            {meta && (
              <div className="mt-5">
                {metaRow(strings.LabelRSSFeedPreventIndexing, meta.preventIndexing ? 'Yes' : 'No')}
                {meta.ownerName && metaRow(strings.LabelRSSFeedCustomOwnerName, meta.ownerName)}
                {meta.ownerEmail && metaRow(strings.LabelRSSFeedCustomOwnerEmail, meta.ownerEmail)}
              </div>
            )}
          </div>
        ) : (
          <div className="w-full">
            <p className="text-lg font-semibold mb-4">{strings.HeaderOpenRSSFeed}</p>

            <div className="w-full relative mb-2">
              <TextInputWithLabel value={newFeedSlug} onChange={setNewFeedSlug} label={strings.LabelRSSFeedSlug} />
              <p className="text-xs text-gray-400 py-0.5 px-1">{supplant(strings.MessageFeedURLWillBe, [demoFeedUrl])}</p>
            </div>
            <RssFeedMetadataBuilder value={metadataDetails} onChange={setMetadataDetails} />

            {isHttp && <p className="w-full pt-2 text-warning text-xs">{strings.NoteRSSFeedPodcastAppsHttps}</p>}
            {!!entity?.hasEpisodesWithoutPubDate && <p className="w-full pt-2 text-warning text-xs">{strings.NoteRSSFeedPodcastAppsPubDate}</p>}
          </div>
        )}
        <div className="flex items-center pt-6" style={userIsAdminOrUp ? undefined : { display: 'none' }}>
          <div className="grow" />
          {currentFeed ? (
            <Btn color="bg-error" small onClick={closeFeed}>
              {strings.ButtonCloseFeed}
            </Btn>
          ) : (
            <Btn color="bg-success" small onClick={openFeed}>
              {strings.ButtonOpenFeed}
            </Btn>
          )}
        </div>
      </div>
    </Modal>
  )
}
