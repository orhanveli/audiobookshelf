import { useEffect, useState } from 'react'
import type { Task } from '@/api/types/misc'
import { elapsedPretty } from '@/lib/format'
import { supplant, useStrings, type Strings } from '@/lib/i18n'
import { isAdminOrUp } from '@/lib/permissions'
import { useSocket } from '@/lib/socket'
import { useSession } from '@/stores/session'
import { Btn } from '../ui/Btn'
import { LoadingSpinner } from '../widgets/LoadingSpinner'
import './ItemTaskRunningCard.css'

interface ScanResults {
  added?: number
  updated?: number
  missing?: number
  elapsed?: number
}

/** Legacy `cards/ItemTaskRunningCard.vue` (a row of the tasks menu). */
export function ItemTaskRunningCard({ task }: { task: Task }) {
  const strings = useStrings()
  const { socket } = useSocket()
  const userIsAdminOrUp = useSession((s) => isAdminOrUp(s.user))
  const [cancelingScan, setCancelingScan] = useState(false)

  const localized = (key: string | null | undefined, subs: (string | number)[] | null | undefined, fallback: string) => {
    const str = key ? strings[key as keyof Strings] : undefined
    return str ? supplant(str, subs ?? []) : fallback
  }
  const title = localized(task.titleKey, task.titleSubs, task.title || 'No Title')
  const description = localized(task.descriptionKey, task.descriptionSubs, task.description || '')
  const failedMessage = localized(task.errorKey, task.errorSubs, task.error || '')
  const isFinished = !!task.isFinished
  const isFailed = !!task.isFailed
  const isLibraryScan = task.action === 'library-scan' || task.action === 'library-match-all'

  let actionIcon = 'settings'
  if (isFailed) actionIcon = 'error'
  else if (isFinished) actionIcon = 'done'
  else if (task.action === 'download-podcast-episode') actionIcon = 'cloud_download'
  else if (task.action === 'encode-m4b') actionIcon = 'sync'
  const taskIconStatus = isFinished ? (isFailed ? 'text-red-500' : 'text-green-500') : ''

  // Legacy `initTask` (watch on `task`): the scan summary line.
  const [specialMessage, setSpecialMessage] = useState('')
  useEffect(() => {
    const scanResults = task.data?.scanResults as ScanResults | undefined
    if (!scanResults) return setSpecialMessage('')
    const strs: string[] = []
    if (scanResults.added) strs.push(supplant(strings.MessageTaskScanItemsAdded, [scanResults.added]))
    if (scanResults.updated) strs.push(supplant(strings.MessageTaskScanItemsUpdated, [scanResults.updated]))
    if (scanResults.missing) strs.push(supplant(strings.MessageTaskScanItemsMissing, [scanResults.missing]))
    const changesDetected = strs.length > 0 ? strs.join(', ') : strings.MessageTaskScanNoChangesNeeded
    const timeElapsed = scanResults.elapsed ? ` (${elapsedPretty(scanResults.elapsed / 1000, false, true)})` : ''
    setSpecialMessage(`${changesDetected}${timeElapsed}`)
  }, [task, strings])

  const cancelScan = () => {
    const libraryId = task.data?.libraryId
    if (!libraryId) {
      console.error('No library id in library-scan task', task)
      return
    }
    setCancelingScan(true)
    socket?.emit('cancel_scan', libraryId)
  }

  return (
    <div className="flex items-center px-1 overflow-hidden">
      <div className="w-8 flex items-center justify-center">{isFinished ? <span className={`material-symbols text-base ${taskIconStatus}`}>{actionIcon}</span> : <LoadingSpinner />}</div>
      <div className="grow px-2 taskRunningCardContent">
        <p className="truncate text-sm">{title}</p>

        <p className="truncate text-xs text-gray-300">{description}</p>
        {specialMessage && <p className="truncate text-xs text-gray-300">{specialMessage}</p>}

        {isFailed && failedMessage ? <p className="text-xs truncate text-red-500">{failedMessage}</p> : !isFinished && cancelingScan ? <p className="text-xs truncate">Canceling...</p> : null}
      </div>
      {userIsAdminOrUp && !isFinished && isLibraryScan && !cancelingScan && (
        <Btn
          color="bg-primary"
          paddingY={1}
          paddingX={1}
          className="text-xs w-16 max-w-16 truncate mr-1"
          onClick={(e) => {
            e.stopPropagation()
            cancelScan()
          }}
        >
          {strings.ButtonCancel}
        </Btn>
      )}
    </div>
  )
}
