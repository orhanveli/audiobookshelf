import { useState } from 'react'
import type { ListeningSession } from '@/api/types/config'
import { formatDatetime, elapsedPrettyExtended, elapsedPretty, secondsToTimestamp } from '@/lib/format'
import { api, ApiError } from '@/lib/http'
import { getString, useStrings } from '@/lib/i18n'
import { getPlayMethodName } from '@/lib/listening-sessions'
import { toast } from '@/lib/toast'
import { useSession } from '@/stores/session'
import { useUiStore } from '@/stores/ui'
import { Btn } from '../ui/Btn'
import { Modal } from './Modal'

const errorText = (error: unknown): string => (error instanceof ApiError && typeof error.data === 'string' ? error.data : '')

function DetailRow({ label, children, small }: { label: string; children: React.ReactNode; small?: boolean }) {
  return (
    <div className="flex items-center -mx-1 mb-1">
      <div className="w-40 px-1 text-gray-200">{label}</div>
      <div className={small ? 'px-1 text-xs' : 'px-1'}>{children}</div>
    </div>
  )
}

const heading = 'font-semibold uppercase text-xs text-gray-400 tracking-wide'

/** Legacy `modals/ListeningSessionModal.vue`: one session's details, with delete (closed) or close (open). */
export function ListeningSessionModal({ open, onOpenChange, session, onRemovedSession, onClosedSession }: { open: boolean; onOpenChange: (open: boolean) => void; session: ListeningSession | null; onRemovedSession?: () => void; onClosedSession?: () => void }) {
  const strings = useStrings()
  const serverSettings = useSession((s) => s.serverSettings)
  const [processing, setProcessing] = useState(false)
  const s = session
  const dateFormat = serverSettings?.dateFormat
  const timeFormat = serverSettings?.timeFormat
  const deviceInfo = s?.deviceInfo || {}
  const hasDeviceInfo = Object.keys(deviceInfo).length > 0
  const username = s?.user?.username || s?.userId || ''
  const osDisplayName = deviceInfo.osName ? `${deviceInfo.osName} ${deviceInfo.osVersion}` : null
  const deviceDisplayName = deviceInfo.manufacturer && deviceInfo.model ? `${deviceInfo.manufacturer} ${deviceInfo.model}` : null
  const clientDisplayName = deviceInfo.clientName ? `${deviceInfo.clientName} ${deviceInfo.clientVersion || ''}` : null
  const isOpenSession = !!s?.open
  const isMediaItemShareSession = s?.mediaPlayer === 'web-share'

  const deleteSession = async () => {
    if (!s) return
    setProcessing(true)
    try {
      await api.delete(`/api/sessions/${s.id}`)
      setProcessing(false)
      toast.success(strings.ToastSessionDeleteSuccess)
      onRemovedSession?.()
      onOpenChange(false)
    } catch (error) {
      setProcessing(false)
      console.error('Failed to delete session', error)
      toast.error(errorText(error) || strings.ToastSessionDeleteFailed)
    }
  }

  const deleteSessionClick = () => useUiStore.getState().showConfirm({ message: strings.MessageConfirmDeleteSession, type: 'yesNo', callback: (confirmed) => confirmed && void deleteSession() })

  const closeSessionClick = async () => {
    if (!s) return
    setProcessing(true)
    try {
      await api.post(`/api/session/${s.id}/close`)
      onOpenChange(false)
      onClosedSession?.()
    } catch (error) {
      console.error('Failed to close session', error)
      toast.error(errorText(error) || strings.ToastSessionCloseFailed)
    }
    setProcessing(false)
  }

  const title = `${strings.HeaderSession} ${s?.id ?? ''}`
  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      name="listening-session-modal"
      title={title}
      processing={processing}
      width={700}
      height="unset"
      outerContent={
        <div className="absolute top-0 left-0 p-5 w-2/3 overflow-hidden">
          <p className="text-lg md:text-2xl text-white truncate">{title}</p>
        </div>
      }
    >
      <div className="w-full rounded-lg bg-bg box-shadow-md overflow-y-auto overflow-x-hidden p-6" style={{ maxHeight: '80vh' }}>
        <div className="flex items-center">
          <p className="text-base text-gray-200">{s?.displayTitle}</p>
          {s?.displayAuthor && <p className="text-xs text-gray-400 px-4">{getString('LabelByAuthor', [s.displayAuthor])}</p>}
        </div>
        <div className="w-full h-px bg-white/10 my-4" />
        <div className="flex flex-wrap mb-4">
          <div className="w-full md:w-2/3">
            <p className={`${heading} mb-2`}>{strings.HeaderDetails}</p>
            <DetailRow label={strings.LabelStartedAt}>{formatDatetime(s?.startedAt, dateFormat, timeFormat)}</DetailRow>
            <DetailRow label={strings.LabelUpdatedAt}>{formatDatetime(s?.updatedAt, dateFormat, timeFormat)}</DetailRow>
            <DetailRow label={strings.LabelTimeListened}>{elapsedPrettyExtended(s?.timeListening)}</DetailRow>
            <DetailRow label={strings.LabelStartTime}>{secondsToTimestamp(s?.startTime ?? 0)}</DetailRow>
            <DetailRow label={strings.LabelLastTime}>{secondsToTimestamp(s?.currentTime ?? 0)}</DetailRow>
            <p className={`${heading} mt-6 mb-2`}>{strings.LabelItem}</p>
            {s?.libraryId && (
              <DetailRow label={`${strings.LabelLibrary} Id`} small>
                {s.libraryId}
              </DetailRow>
            )}
            <DetailRow label={`${strings.LabelLibraryItem} Id`} small>
              {s?.libraryItemId}
            </DetailRow>
            {s?.episodeId && (
              <DetailRow label={`${strings.LabelEpisode} Id`} small>
                {s.episodeId}
              </DetailRow>
            )}
            <DetailRow label={strings.LabelMediaType}>{s?.mediaType}</DetailRow>
            <DetailRow label={strings.LabelDuration}>{elapsedPretty(s?.duration ?? 0)}</DetailRow>
          </div>
          <div className="w-full md:w-1/3">
            {!isMediaItemShareSession && <p className={`${heading} mb-2 mt-6 md:mt-0`}>{strings.LabelUser}</p>}
            {!isMediaItemShareSession && <p className="mb-1 text-xs">{username}</p>}
            <p className={`${heading} mt-6 mb-2`}>{strings.LabelMediaPlayer}</p>
            <p className="mb-1">{getPlayMethodName(s?.playMethod)}</p>
            <p className="mb-1">{s?.mediaPlayer}</p>
            {hasDeviceInfo && <p className={`${heading} mt-6 mb-2`}>{strings.LabelDevice}</p>}
            {clientDisplayName && <p className="mb-1">{clientDisplayName}</p>}
            {deviceInfo.ipAddress && <p className="mb-1">{deviceInfo.ipAddress}</p>}
            {osDisplayName && <p className="mb-1">{osDisplayName}</p>}
            {deviceInfo.browserName && <p className="mb-1">{deviceInfo.browserName}</p>}
            {deviceDisplayName && <p className="mb-1">{deviceDisplayName}</p>}
            {deviceInfo.sdkVersion && (
              <p className="mb-1">
                SDK {strings.LabelVersion}: {deviceInfo.sdkVersion}
              </p>
            )}
            {deviceInfo.deviceType && (
              <p className="mb-1">
                {strings.LabelType}: {deviceInfo.deviceType}
              </p>
            )}
          </div>
        </div>
        <div className="flex items-center">
          {!isOpenSession && !isMediaItemShareSession ? (
            <Btn small color="bg-error" onClick={deleteSessionClick}>
              {strings.ButtonDelete}
            </Btn>
          ) : !isMediaItemShareSession ? (
            <Btn small color="bg-error" onClick={() => void closeSessionClick()}>
              {strings.ButtonCloseSession}
            </Btn>
          ) : null}
        </div>
      </div>
    </Modal>
  )
}
