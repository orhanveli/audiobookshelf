import { useSearch } from '@tanstack/react-router'
import { useCallback, useEffect, useImperativeHandle, useRef, useState, type Ref } from 'react'
import { applyBackup, backupDownloadUrl, createBackup, deleteBackup, loadBackups as fetchBackups, uploadBackup } from '@/api/backups'
import type { Backup, BackupsResponse } from '@/api/types/config-b'
import { routerBasePath } from '@/config'
import { downloadFile } from '@/lib/download'
import { bytesPretty, formatDatetime } from '@/lib/format'
import { ApiError } from '@/lib/http'
import { getString, useStrings } from '@/lib/i18n'
import { toast } from '@/lib/toast'
import { useSession } from '@/stores/session'
import { useUiStore } from '@/stores/ui'
import { Dialog } from '../prompt/Dialog'
import { Btn } from '../ui/Btn'
import { FileInput } from '../ui/FileInput'
import { LoadingIndicator } from '../ui/LoadingIndicator'
import { Tooltip } from '../ui/Tooltip'
import './BackupsTable.css'

/** Legacy `location.replace` after a restore (jsdom cannot navigate, so tests spy on it). */
export const backupNavigation = {
  replace(url: string): void {
    window.location.replace(url)
  }
}

export interface BackupsTableHandle {
  loadBackups: () => void
}

const errorData = (error: unknown): string => (error instanceof ApiError && typeof error.data === 'string' ? error.data : '')
const sorted = (backups: Backup[]) => [...backups].sort((a, b) => b.createdAt - a.createdAt)

/** Legacy `tables/BackupsTable.vue`: upload, create, restore (confirm dialog), download and delete backups. */
export function BackupsTable({ onLoaded, ref }: { onLoaded: (data: BackupsResponse) => void; ref?: Ref<BackupsTableHandle> }) {
  const strings = useStrings()
  const serverSettings = useSession((s) => s.serverSettings)
  const showConfirm = useUiStore((s) => s.showConfirm)
  const search: { backup?: string } = useSearch({ strict: false })
  const [backups, setBackups] = useState<Backup[]>([])
  const [processing, setProcessing] = useState(false)
  const [isBackingUp, setIsBackingUp] = useState(false)
  const [isApplyingBackup, setIsApplyingBackup] = useState(false)
  const [showConfirmApply, setShowConfirmApply] = useState(false)
  const [selectedBackup, setSelectedBackup] = useState<Backup | null>(null)
  const fileInput = useRef<{ reset: () => void }>(null)
  const onLoadedRef = useRef(onLoaded)
  onLoadedRef.current = onLoaded
  const datetime = (b: Backup) => formatDatetime(b.createdAt, serverSettings?.dateFormat, serverSettings?.timeFormat)

  const loadBackups = useCallback(() => {
    setProcessing(true)
    fetchBackups()
      .then((data) => {
        onLoadedRef.current(data)
        setBackups(sorted(data.backups ?? []))
      })
      .catch((error) => {
        console.error('Failed to load backups', error)
        toast.error(getString('ToastFailedToLoadData'))
      })
      .finally(() => setProcessing(false))
  }, [])
  useImperativeHandle(ref, () => ({ loadBackups }), [loadBackups])

  useEffect(() => {
    loadBackups()
    if (search.backup) toast.success(getString('ToastBackupAppliedSuccess'))
    // Legacy `mounted`: once.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const confirmApply = async () => {
    if (!selectedBackup) return
    setShowConfirmApply(false)
    setIsApplyingBackup(true)
    try {
      await applyBackup(selectedBackup.id)
      backupNavigation.replace(`${routerBasePath}/config/backups?backup=1`)
    } catch (error) {
      console.error('Failed to apply backup', error)
      toast.error(errorData(error) || strings.ToastBackupRestoreFailed)
    } finally {
      setIsApplyingBackup(false)
    }
  }

  const deleteBackupClick = (backup: Backup) => {
    showConfirm({
      message: getString('MessageConfirmDeleteBackup', [datetime(backup)]),
      type: 'yesNo',
      callback: async (confirmed) => {
        if (!confirmed) return
        setProcessing(true)
        try {
          setBackups(sorted((await deleteBackup(backup.id)).backups ?? []))
          toast.success(strings.ToastBackupDeleteSuccess)
        } catch (error) {
          console.error(error)
          toast.error(strings.ToastBackupDeleteFailed)
        } finally {
          setProcessing(false)
        }
      }
    })
  }

  const clickCreateBackup = async () => {
    setIsBackingUp(true)
    try {
      const data = await createBackup()
      toast.success(strings.ToastBackupCreateSuccess)
      setBackups(sorted(data.backups ?? []))
    } catch (error) {
      console.error('Failed', error)
      toast.error(strings.ToastBackupCreateFailed)
    } finally {
      setIsBackingUp(false)
    }
  }

  const backupUploaded = async (file: File) => {
    setProcessing(true)
    try {
      setBackups(sorted((await uploadBackup(file)).backups ?? []))
      toast.success(strings.ToastBackupUploadSuccess)
    } catch (error) {
      console.error(error)
      toast.error(errorData(error) || strings.ToastBackupUploadFailed)
    } finally {
      setProcessing(false)
    }
  }

  return (
    <div className="text-center mt-4 relative">
      <div className="flex py-4">
        <FileInput ref={fileInput} className="mr-2" accept=".audiobookshelf" onChange={backupUploaded}>
          {strings.ButtonUploadBackup}
        </FileInput>
        <div className="grow" />
        <Btn loading={isBackingUp} onClick={clickCreateBackup}>
          {strings.ButtonCreateBackup}
        </Btn>
      </div>
      <div className="relative">
        <table id="backups">
          <tbody>
            <tr>
              <th>{strings.LabelFile}</th>
              <th className="hidden sm:table-cell w-32 md:w-56">{strings.LabelDatetime}</th>
              <th className="hidden sm:table-cell w-20 md:w-28">{strings.LabelSize}</th>
              <th className="w-36"></th>
            </tr>
            {backups.map((backup) => (
              <tr key={backup.id} className={!backup.serverVersion ? 'bg-error/10' : ''}>
                <td>
                  <p className="truncate text-xs sm:text-sm md:text-base">/{backup.path.replace(/\\/g, '/')}</p>
                </td>
                <td className="hidden sm:table-cell font-sans text-sm">{datetime(backup)}</td>
                <td className="hidden sm:table-cell font-mono md:text-sm text-xs">{bytesPretty(backup.fileSize)}</td>
                <td>
                  <div className="w-full flex flex-row items-center justify-center">
                    {backup.serverVersion && backup.key ? (
                      <Btn small color="bg-primary" onClick={() => (setSelectedBackup(backup), setShowConfirmApply(true))}>
                        {strings.ButtonRestore}
                      </Btn>
                    ) : (
                      <Tooltip text="This backup was created with an old version of audiobookshelf no longer supported" direction="bottom" className="mx-2 flex items-center">
                        <span className="material-symbols text-2xl text-error">error_outline</span>
                      </Tooltip>
                    )}

                    <button aria-label="Download backup" className="inline-flex material-symbols text-xl mx-1 mt-1 text-white/70 hover:text-white/100" onClick={(e) => (e.stopPropagation(), downloadFile(backupDownloadUrl(backup.id)))}>
                      download
                    </button>

                    <button aria-label="Delete backup" className="inline-flex material-symbols text-xl mx-1 text-white/70 hover:text-error" onClick={(e) => (e.stopPropagation(), deleteBackupClick(backup))}>
                      delete
                    </button>
                  </div>
                </td>
              </tr>
            ))}
            {!backups.length && (
              <tr className="staticrow">
                <td colSpan={4} className="text-lg">
                  {strings.MessageNoBackups}
                </td>
              </tr>
            )}
          </tbody>
        </table>
        {processing && (
          <div className="absolute top-0 left-0 w-full h-full bg-black/25 flex items-center justify-center">
            <LoadingIndicator />
          </div>
        )}
      </div>

      <Dialog open={showConfirmApply} onOpenChange={setShowConfirmApply} ariaLabel={strings.MessageImportantNotice} width={675}>
        {selectedBackup && (
          <div className="px-4 w-full text-sm py-6 rounded-lg bg-bg shadow-lg border border-black-300">
            <p className="text-error text-lg font-semibold">{strings.MessageImportantNotice}</p>
            {/* i18n string HTML (legacy v-html); no user data. */}
            <p className="text-base py-1" dangerouslySetInnerHTML={{ __html: strings.MessageRestoreBackupWarning }} />

            <p className="text-lg text-center my-8">
              {strings.MessageRestoreBackupConfirm} {datetime(selectedBackup)}?
            </p>
            <div className="flex px-1 items-center">
              <Btn color="bg-primary" onClick={() => setShowConfirmApply(false)}>
                {strings.ButtonNevermind}
              </Btn>
              <div className="grow" />
              <Btn color="bg-success" onClick={confirmApply}>
                {strings.ButtonRestore}
              </Btn>
            </div>
          </div>
        )}
      </Dialog>

      {isApplyingBackup && (
        <div className="absolute inset-0 w-full h-full flex items-center justify-center bg-black/20 rounded-md">
          <LoadingIndicator />
        </div>
      )}
    </div>
  )
}
