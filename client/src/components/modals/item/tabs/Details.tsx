import { apiErrorText } from '@/lib/http'
import { useEffect, useRef, useState } from 'react'
import { quickMatchItem, rescanItem, updateItemMedia } from '@/api/item-edit'
import { useLibraries } from '@/api/libraries'
import { useTasks } from '@/api/tasks'
import { type ItemEditTabProps } from '@/lib/item-edit'
import { getString, useStrings } from '@/lib/i18n'
import { isAdminOrUp } from '@/lib/permissions'
import { toast } from '@/lib/toast'
import { useSession } from '@/stores/session'
import { Btn } from '../../../ui/Btn'
import { Tooltip } from '../../../ui/Tooltip'
import { BookDetailsEdit, type BookDetailsEditHandle } from '../../../widgets/BookDetailsEdit'
import { PodcastDetailsEdit, type PodcastDetailsEditHandle } from '../../../widgets/PodcastDetailsEdit'
import { escapeHtml } from '@/lib/sanitize'

const libraryScanActions = ['library-scan', 'library-match-all']

/** Legacy `modals/item/tabs/Details.vue`. */
export function Details({ libraryItem, processing, setProcessing, onClose }: ItemEditTabProps) {
  const strings = useStrings()
  const userIsAdminOrUp = useSession((s) => isAdminOrUp(s.user))
  const libraries = useLibraries().data
  const tasks = useTasks().data?.tasks
  const [isScrollable, setIsScrollable] = useState(false)
  const [rescanning, setRescanning] = useState(false)
  const [quickMatching, setQuickMatching] = useState(false)
  const bookRef = useRef<BookDetailsEditHandle>(null)
  const podcastRef = useRef<PodcastDetailsEditHandle>(null)
  const formWrapper = useRef<HTMLDivElement>(null)

  const libraryId = libraryItem.libraryId
  const libraryProvider = libraries?.find((l) => l.id === libraryId)?.provider || 'google'
  const isLibraryScanning = !!tasks?.some((t) => libraryScanActions.includes(t.action) && t.data?.libraryId === libraryId && !t.isFinished)

  useEffect(() => {
    const el = formWrapper.current
    if (!el) return
    const observer = new ResizeObserver(() => setIsScrollable(el.scrollHeight > el.clientHeight))
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  const quickMatch = () => {
    const detailsEdit = bookRef.current ?? podcastRef.current
    if (quickMatching || !detailsEdit) return
    const { title: matchTitle, author } = detailsEdit.getTitleAndAuthorName()
    if (!matchTitle) {
      toast.error(strings.ToastTitleRequired)
      return
    }
    setQuickMatching(true)
    quickMatchItem(libraryItem.id, { provider: libraryProvider, title: matchTitle || null, author: author || null })
      .then((res) => {
        if (res.warning) toast.warning(res.warning)
        else if (res.updated) toast.success(strings.ToastItemDetailsUpdateSuccess)
        else toast.info(strings.ToastNoUpdatesNecessary)
      })
      .catch((error) => {
        console.error('Failed to match', error)
        toast.error(apiErrorText(error) || 'Failed to match')
      })
      .finally(() => setQuickMatching(false))
  }

  const rescan = () => {
    setRescanning(true)
    rescanItem(libraryItem.id)
      .then((data) => {
        const result = data.result
        // Legacy passes `this.title`, which Details.vue never defines: the toast keeps its literal `{0}` (ledger row).
        if (!result) toast.error(getString('ToastRescanFailed'))
        else if (result === 'UPDATED') toast.success(strings.ToastRescanUpdated)
        else if (result === 'UPTODATE') toast.success(strings.ToastRescanUpToDate)
        else if (result === 'REMOVED') toast.error(strings.ToastRescanRemoved)
      })
      .catch((error) => {
        console.error('Failed to scan library item', error)
        toast.error(strings.ToastScanFailed)
      })
      .finally(() => setRescanning(false))
  }

  /** `null` when nothing was tried, `false` when nothing was saved, `true` when saved. */
  const save = async (): Promise<boolean | null> => {
    const detailsEdit = bookRef.current ?? podcastRef.current
    if (processing || !detailsEdit) return null
    const updatedDetails = detailsEdit.getDetails()
    if (!updatedDetails.hasChanges) {
      toast.info(strings.MessageNoUpdatesWereNecessary)
      return false
    }
    setProcessing(true)
    const updateResult = await updateItemMedia(libraryItem.id, updatedDetails.updatePayload).catch((error) => {
      console.error('Failed to update', error)
      return false as const
    })
    setProcessing(false)
    if (updateResult) {
      if (updateResult.updated) {
        toast.success(strings.ToastItemDetailsUpdateSuccess)
        return true
      }
      toast.info(strings.MessageNoUpdatesWereNecessary)
    }
    return false
  }

  const saveAndClose = async () => {
    const wasUpdated = await save()
    if (wasUpdated !== null) onClose()
  }

  return (
    <div className="w-full h-full relative">
      <div ref={formWrapper} id="formWrapper" className="w-full overflow-y-auto" style={{ height: 'calc(100% - 80px)', maxHeight: 'calc(100% - 80px)' }}>
        {libraryItem.mediaType === 'book' ? <BookDetailsEdit ref={bookRef} libraryItem={libraryItem} onSubmit={saveAndClose} /> : <PodcastDetailsEdit ref={podcastRef} libraryItem={libraryItem} onSubmit={saveAndClose} />}
      </div>

      <div className={`absolute bottom-0 left-0 w-full py-2 md:py-4 bg-bg ${isScrollable ? 'box-shadow-md-up' : 'border-t border-white/5'}`}>
        <div className="flex items-center px-4">
          <Tooltip html disabled={quickMatching} text={getString('MessageQuickMatchDescription', [escapeHtml(libraryProvider)])} direction="bottom" className="mr-2 md:mr-4">
            {userIsAdminOrUp && (
              <Btn loading={quickMatching} color="bg-bg" type="button" className="h-full" small onClick={(e) => (e.stopPropagation(), e.preventDefault(), quickMatch())}>
                {strings.ButtonQuickMatch}
              </Btn>
            )}
          </Tooltip>

          {userIsAdminOrUp && !libraryItem.isFile && (
            <Btn loading={rescanning} disabled={isLibraryScanning} color="bg-bg" type="button" className="h-full" small onClick={(e) => (e.stopPropagation(), e.preventDefault(), rescan())}>
              {strings.ButtonReScan}
            </Btn>
          )}

          <div className="grow" />

          {/* desktop */}
          <Btn onClick={() => void save()} className="mx-2 hidden md:block">
            {strings.ButtonSave}
          </Btn>
          <Btn onClick={() => void saveAndClose()} className="mx-2 hidden md:block">
            {strings.ButtonSaveAndClose}
          </Btn>
          {/* mobile */}
          <Btn onClick={() => void saveAndClose()} className="mx-2 md:hidden">
            {strings.ButtonSave}
          </Btn>
        </div>
      </div>
    </div>
  )
}
