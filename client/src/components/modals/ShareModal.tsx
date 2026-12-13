import { useState } from 'react'
import type { MediaItemShare } from '@/api/types/misc'
import { routerBasePath } from '@/config'
import { ApiError, api } from '@/lib/http'
import { elapsedPrettyExtended, formatDatetime } from '@/lib/format'
import { supplant, useStrings } from '@/lib/i18n'
import { randomId } from '@/lib/random-id'
import { toast } from '@/lib/toast'
import { useSession } from '@/stores/session'
import { useUiStore } from '@/stores/ui'
import { Dropdown } from '../ui/Dropdown'
import { Btn } from '../ui/Btn'
import { IconBtn } from '../ui/IconBtn'
import { TextInput } from '../ui/TextInput'
import { ToggleSwitch } from '../ui/ToggleSwitch'
import { Tooltip } from '../ui/Tooltip'
import { Modal } from './Modal'

type DurationUnit = 'minutes' | 'hours' | 'days'

const escapeHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

const errorText = (error: unknown, fallback: string) => (error instanceof ApiError && typeof error.data === 'string' && error.data) || fallback

/**
 * Legacy `components/modals/ShareModal.vue`: a book's public share (URL, downloadable, expiry), or a form to create one.
 * Mounted once by GlobalModals; it reads `useUiStore().modals.share`. Shows only what the server sends (no password hash).
 */
export function ShareModal() {
  const strings = useStrings()
  const slot = useUiStore((s) => s.modals.share)
  const dateFormat = useSession((s) => s.serverSettings?.dateFormat)
  const timeFormat = useSession((s) => s.serverSettings?.timeFormat)
  const [processing, setProcessing] = useState(false)
  const [newShareSlug, setNewShareSlug] = useState('')
  // Duration, unit and downloadable are kept between openings, like legacy's always-mounted modal.
  const [newShareDuration, setNewShareDuration] = useState<string | number>(0)
  const [shareDurationUnit, setShareDurationUnit] = useState<DurationUnit>('minutes')
  const [isDownloadable, setIsDownloadable] = useState(false)
  const [currentShare, setCurrentShare] = useState<MediaItemShare | null>(null)
  const [openedFor, setOpenedFor] = useState<typeof slot>(undefined)

  // Legacy `init()` on show
  if (slot !== openedFor) {
    setOpenedFor(slot)
    if (slot) {
      setNewShareSlug(randomId(10))
      setCurrentShare(slot.share ? { ...slot.share } : null)
    }
  }

  const close = () => useUiStore.getState().closeGlobalModal('share')
  const durationUnits = [
    { text: strings.LabelMinutes, value: 'minutes' as const },
    { text: strings.LabelHours, value: 'hours' as const },
    { text: strings.LabelDays, value: 'days' as const }
  ]
  const demoShareUrl = `${window.origin}${routerBasePath}/share/${newShareSlug}`
  const currentShareUrl = currentShare ? `${window.origin}${routerBasePath}/share/${currentShare.slug}` : ''
  const currentShareTimeRemaining = (() => {
    if (!currentShare) return 'Error'
    if (!currentShare.expiresAt) return strings.LabelPermanent
    const msRemaining = new Date(currentShare.expiresAt).valueOf() - Date.now()
    if (msRemaining <= 0) return 'Expired'
    return elapsedPrettyExtended(msRemaining / 1000, true, false)
  })()
  const durationNumber = Number(newShareDuration)
  const expireDurationSeconds = !durationNumber || isNaN(durationNumber) ? 0 : durationNumber * (shareDurationUnit === 'minutes' ? 60 : shareDurationUnit === 'hours' ? 3600 : 86400)
  const expirationDateString = expireDurationSeconds ? formatDatetime(Date.now() + expireDurationSeconds * 1000, dateFormat, timeFormat) : strings.LabelPermanent

  const deleteShare = () => {
    if (!currentShare) return
    setProcessing(true)
    api
      .delete(`/api/share/mediaitem/${currentShare.id}`)
      .then(() => setCurrentShare(null))
      .catch((error: unknown) => {
        console.error('deleteShare', error)
        toast.error(errorText(error, 'Failed to delete share'))
      })
      .finally(() => setProcessing(false))
  }

  const openShare = () => {
    if (!slot) return
    if (!newShareSlug) {
      toast.error(strings.ToastSlugRequired)
      return
    }
    const payload = {
      slug: newShareSlug,
      mediaItemType: 'book',
      mediaItemId: slot.libraryItem.media.id,
      expiresAt: expireDurationSeconds ? Date.now() + expireDurationSeconds * 1000 : 0,
      isDownloadable
    }
    setProcessing(true)
    api
      .post<MediaItemShare>('/api/share/mediaitem', payload)
      .then((data) => setCurrentShare(data))
      .catch((error: unknown) => {
        console.error('openShare', error)
        toast.error(errorText(error, 'Failed to share item'))
      })
      .finally(() => setProcessing(false))
  }

  return (
    <Modal
      open={!!slot}
      onOpenChange={(open) => !open && close()}
      name="share"
      title={strings.LabelShare}
      width={600}
      height="unset"
      processing={processing}
      outerContent={
        <div className="absolute top-0 left-0 p-5 w-2/3 overflow-hidden">
          <p className="text-3xl text-white truncate">{strings.LabelShare}</p>
        </div>
      }
    >
      <div className="px-6 py-8 w-full text-sm rounded-lg bg-bg shadow-lg border border-black-300 overflow-y-auto overflow-x-hidden" style={{ maxHeight: '80vh' }}>
        <div className="absolute top-0 right-0 p-4">
          <Tooltip text={strings.LabelClickForMoreInfo} className="inline-flex ml-2">
            <a href="https://audiobookshelf.org/docs/documentation/libraries/common-content/public-shares#media-item-shares" target="_blank" className="inline-flex">
              <span className="material-symbols text-xl w-5 text-gray-200">help_outline</span>
            </a>
          </Tooltip>
        </div>
        {currentShare ? (
          <>
            <div className="w-full py-2">
              <label className="px-1 text-sm font-semibold block">{strings.LabelShareURL}</label>
              <TextInput value={currentShareUrl} showCopy readonly />
            </div>
            <div className="w-full py-2 px-1">
              {currentShare.isDownloadable && <p className="text-sm mb-2">{strings.LabelDownloadable}</p>}
              {currentShare.expiresAt ? <p>{supplant(strings.MessageShareExpiresIn, [currentShareTimeRemaining])}</p> : <p>{strings.LabelPermanent}</p>}
            </div>
          </>
        ) : (
          <>
            <div className="flex flex-col sm:flex-row items-center justify-between space-y-4 sm:space-y-0 sm:space-x-4 mb-2">
              <div className="w-full sm:w-48">
                <label className="px-1 text-sm font-semibold block">{strings.LabelSlug}</label>
                <TextInput value={newShareSlug} onChange={setNewShareSlug} className="text-base h-10" />
              </div>
              <div className="grow" />
              <div className="w-full sm:w-80">
                <label className="px-1 text-sm font-semibold block">{strings.LabelDuration}</label>
                <div className="inline-flex items-center space-x-2">
                  <div>
                    <IconBtn icon="remove" size={10} onClick={() => Number(newShareDuration) > 0 && setNewShareDuration(Number(newShareDuration) - 1)} />
                  </div>
                  <TextInput value={newShareDuration} onChange={setNewShareDuration} type="number" textCenter noSpinner className="text-center max-w-12 min-w-12 h-10 text-base" />
                  <div>
                    <IconBtn icon="add" size={10} onClick={() => setNewShareDuration(Number(newShareDuration) + 1)} />
                  </div>
                  <div className="w-28">
                    <Dropdown value={shareDurationUnit} onChange={setShareDurationUnit} items={durationUnits} />
                  </div>
                </div>
              </div>
            </div>
            <div className="flex items-center w-full md:w-1/2 mb-4">
              <p className="text-sm text-gray-300 py-1 px-1">{strings.LabelDownloadable}</p>
              <ToggleSwitch size="sm" value={isDownloadable} onChange={setIsDownloadable} />
              <Tooltip text={strings.LabelShareDownloadableHelp}>
                <p className="pl-4 text-sm">
                  <span className="material-symbols icon-text text-sm">info</span>
                </p>
              </Tooltip>
            </div>
            {/* The strings carry <strong>; the slug is user input, so it is escaped (legacy inserted it raw). */}
            <p className="text-sm text-gray-300 py-1 px-1" dangerouslySetInnerHTML={{ __html: supplant(strings.MessageShareURLWillBe, [escapeHtml(demoShareUrl)]) }} />
            <p className="text-sm text-gray-300 py-1 px-1" dangerouslySetInnerHTML={{ __html: supplant(strings.MessageShareExpirationWillBe, [escapeHtml(expirationDateString)]) }} />
          </>
        )}
        <div className="flex items-center pt-6">
          <div className="grow" />
          {currentShare ? (
            <Btn color="bg-error" small onClick={deleteShare}>
              {strings.ButtonDelete}
            </Btn>
          ) : (
            <Btn color="bg-success" small onClick={openShare}>
              {strings.ButtonShare}
            </Btn>
          )}
        </div>
      </div>
    </Modal>
  )
}
