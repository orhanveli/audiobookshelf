import { useRef, useState, type FormEvent } from 'react'
import { saveBackupPath as patchBackupPath } from '@/api/backups'
import { updateServerSettings } from '@/api/settings'
import type { BackupsResponse } from '@/api/types/config-b'
import { SettingsContent } from '@/components/app/SettingsContent'
import { BackupScheduleModal } from '@/components/modals/BackupScheduleModal'
import { BackupsTable, type BackupsTableHandle } from '@/components/tables/BackupsTable'
import { Btn } from '@/components/ui/Btn'
import { TextInput } from '@/components/ui/TextInput'
import { ToggleSwitch } from '@/components/ui/ToggleSwitch'
import { Tooltip } from '@/components/ui/Tooltip'
import { getNextScheduledDate, parseCronExpression } from '@/lib/cron'
import { formatJsDatetime } from '@/lib/format'
import { ApiError } from '@/lib/http'
import { useStrings } from '@/lib/i18n'
import { toast } from '@/lib/toast'
import { useSession } from '@/stores/session'

/** Legacy `pages/config/backups.vue`. Non-admins are redirected by the route. */
export function Page() {
  const strings = useStrings()
  const serverSettings = useSession((s) => s.serverSettings)
  const table = useRef<BackupsTableHandle>(null)
  const [updatingServerSettings, setUpdatingServerSettings] = useState(false)
  // Legacy `initServerSettings` on mount.
  const [enableBackups, setEnableBackups] = useState(() => !!serverSettings?.backupSchedule)
  const [backupsToKeep, setBackupsToKeep] = useState<string | number>(() => serverSettings?.backupsToKeep || 2)
  const [maxBackupSize, setMaxBackupSize] = useState<string | number>(() => (serverSettings?.maxBackupSize === 0 ? 0 : serverSettings?.maxBackupSize || 1))
  const [cronExpression, setCronExpression] = useState(() => serverSettings?.backupSchedule || '30 1 * * *')
  const [showCronBuilder, setShowCronBuilder] = useState(false)
  const [showEditBackupPath, setShowEditBackupPath] = useState(false)
  const [backupPathEnvSet, setBackupPathEnvSet] = useState(false)
  const [backupLocation, setBackupLocation] = useState('')
  const [newBackupLocation, setNewBackupLocation] = useState('')
  const [savingBackupPath, setSavingBackupPath] = useState(false)
  const canEditBackup = !backupPathEnvSet

  const parsed = cronExpression ? parseCronExpression(cronExpression) : null
  const scheduleDescription = !cronExpression ? '' : parsed ? parsed.description : `${strings.LabelCustomCronExpression} ${cronExpression}`
  const nextBackupDate = cronExpression ? formatJsDatetime(getNextScheduledDate(cronExpression), serverSettings?.dateFormat, serverSettings?.timeFormat) || '' : ''

  const backupsLoaded = (data: BackupsResponse) => {
    setBackupLocation(data.backupLocation ?? '')
    setNewBackupLocation(data.backupLocation ?? '')
    setBackupPathEnvSet(!!data.backupPathEnvSet)
  }

  const cancelEditBackupPath = () => {
    setNewBackupLocation(backupLocation)
    setShowEditBackupPath(false)
  }

  const saveBackupPath = async (e: FormEvent) => {
    e.preventDefault()
    const path = newBackupLocation.trim()
    if (!path) return void toast.error(strings.MessageBackupsLocationPathEmpty)
    setNewBackupLocation(path)
    if (path === backupLocation) return setShowEditBackupPath(false)

    setSavingBackupPath(true)
    try {
      await patchBackupPath(path)
      setBackupLocation(path)
      setShowEditBackupPath(false)
      table.current?.loadBackups()
    } catch (error) {
      console.error('Failed to save backup path', error)
      toast.error((error instanceof ApiError && typeof error.data === 'string' && error.data) || strings.ToastFailedToUpdate)
    } finally {
      setSavingBackupPath(false)
    }
  }

  // The committed input value is passed in: state set by the same event is not visible here yet.
  const updateBackupsSettings = async ({ enable = enableBackups, keepValue = backupsToKeep, maxValue = maxBackupSize }: { enable?: boolean; keepValue?: string | number; maxValue?: string | number } = {}) => {
    const maxSize = Number(maxValue)
    const keep = Number(keepValue)
    if (isNaN(maxSize) || maxSize < 0) return void toast.error(strings.ToastBackupInvalidMaxSize)
    if (isNaN(keep) || keep <= 0 || keep > 99) return void toast.error(strings.ToastBackupInvalidMaxKeep)
    setUpdatingServerSettings(true)
    await updateServerSettings({ backupSchedule: enable ? cronExpression : false, backupsToKeep: keep, maxBackupSize: maxSize })
    setUpdatingServerSettings(false)
  }

  return (
    <div>
      <SettingsContent headerText={strings.HeaderBackups} description={strings.MessageBackupsDescription}>
        {backupLocation && (
          <div className="mb-4 max-w-full overflow-hidden">
            <div className="flex items-center mb-0.5">
              <span className="material-symbols text-2xl text-black-50 mr-2">folder</span>
              <span className="text-white/60 uppercase text-sm whitespace-nowrap">{strings.LabelBackupLocation}:</span>
            </div>
            {!showEditBackupPath ? (
              <div className="inline-flex items-center w-full overflow-hidden">
                <p className="text-gray-100 max-w-[calc(100%-40px)] text-sm sm:text-base break-words">{backupLocation}</p>
                <div className="w-10 min-w-10 flex items-center justify-center">
                  <button className="text-black-50 hover:text-yellow-500 inline-flex" type="button" onClick={() => setShowEditBackupPath((v) => !v)}>
                    <span className="material-symbols text-lg">edit</span>
                  </button>
                </div>
              </div>
            ) : (
              <div>
                <form className="flex items-center w-full space-x-1" onSubmit={saveBackupPath}>
                  <TextInput value={newBackupLocation} onChange={setNewBackupLocation} disabled={savingBackupPath || !canEditBackup} className="w-full max-w-[calc(100%-50px)] text-sm h-8" />
                  {canEditBackup && (
                    <Btn small loading={savingBackupPath} color="bg-success" type="submit" className="h-8">
                      {strings.ButtonSave}
                    </Btn>
                  )}
                  <Btn small disabled={savingBackupPath} type="button" className="h-8" onClick={cancelEditBackupPath}>
                    {strings.ButtonCancel}
                  </Btn>
                </form>
                <p className="text-sm text-warning/80 pt-1">{canEditBackup ? strings.MessageBackupsLocationEditNote : strings.MessageBackupsLocationNoEditNote}</p>
              </div>
            )}
          </div>
        )}

        <div className="flex items-center py-2">
          {/* Legacy passed `small`, which is not a ToggleSwitch prop: the default size. */}
          <ToggleSwitch value={enableBackups} disabled={updatingServerSettings} onChange={(v) => (setEnableBackups(v), void updateBackupsSettings({ enable: v }))} />
          <Tooltip html text={strings.LabelBackupsEnableAutomaticBackupsHelp}>
            <p className="pl-4 text-lg">
              {strings.LabelBackupsEnableAutomaticBackups} <span className="material-symbols icon-text">info</span>
            </p>
          </Tooltip>
        </div>

        {enableBackups && (
          <div className="mb-6">
            <div className="flex items-center pl-0 sm:pl-6 mb-2">
              <span className="material-symbols text-xl sm:text-2xl text-black-50 mr-2">schedule</span>
              <div className="w-32 min-w-32 sm:w-40 sm:min-w-40">
                <span className="text-white/60 uppercase text-sm">{strings.HeaderSchedule}:</span>
              </div>
              <div className="text-gray-100 text-sm sm:text-base">{scheduleDescription}</div>
              <button className="ml-2 text-black-50 hover:text-yellow-500 inline-flex" type="button" onClick={() => setShowCronBuilder((v) => !v)}>
                <span className="material-symbols text-lg">edit</span>
              </button>
            </div>

            {nextBackupDate && (
              <div className="flex items-center pl-0 sm:pl-6 py-0.5">
                <span className="material-symbols text-xl sm:text-2xl text-black-50 mr-2">event</span>
                <div className="w-32 min-w-32 sm:w-40 sm:min-w-40">
                  <span className="text-white/60 uppercase text-sm">{strings.LabelNextBackupDate}:</span>
                </div>
                <div className="text-gray-100 text-sm sm:text-base">{nextBackupDate}</div>
              </div>
            )}
          </div>
        )}

        <div className="flex items-center py-2">
          <TextInput type="number" value={backupsToKeep} onChange={setBackupsToKeep} onCommit={(v) => void updateBackupsSettings({ keepValue: v })} noSpinner disabled={updatingServerSettings} paddingX={1} textCenter className="w-10" />
          <Tooltip html text={strings.LabelBackupsNumberToKeepHelp}>
            <p className="pl-4 text-lg">
              {strings.LabelBackupsNumberToKeep} <span className="material-symbols icon-text">info</span>
            </p>
          </Tooltip>
        </div>

        <div className="flex items-center py-2">
          <TextInput type="number" value={maxBackupSize} onChange={setMaxBackupSize} onCommit={(v) => void updateBackupsSettings({ maxValue: v })} noSpinner disabled={updatingServerSettings} paddingX={1} textCenter className="w-10" />
          <Tooltip html text={strings.LabelBackupsMaxBackupSizeHelp}>
            <p className="pl-4 text-lg">
              {strings.LabelBackupsMaxBackupSize} <span className="material-symbols icon-text">info</span>
            </p>
          </Tooltip>
        </div>

        <BackupsTable ref={table} onLoaded={backupsLoaded} />

        <BackupScheduleModal open={showCronBuilder} onOpenChange={setShowCronBuilder} cronExpression={cronExpression} onCronExpressionChange={setCronExpression} />
      </SettingsContent>
    </div>
  )
}
