import { useNavigate } from '@tanstack/react-router'
import { useEffect, useState } from 'react'
import { addUpdateUserInList, removeUserFromList, useUsersWithLatestSession } from '@/api/users'
import type { DeviceInfo, UserWithSession } from '@/api/types/config'
import { cn } from '@/lib/cn'
import { dateDistanceFromNow, formatDate, formatDatetime } from '@/lib/format'
import { api } from '@/lib/http'
import { getString, useStrings } from '@/lib/i18n'
import { isRoot } from '@/lib/permissions'
import { useSocketEvent } from '@/lib/socket'
import { toast } from '@/lib/toast'
import { usePresence } from '@/stores/presence'
import { useSession } from '@/stores/session'
import { useUiStore } from '@/stores/ui'
import { Tooltip } from '../ui/Tooltip'
import { OnlineIndicator } from '../widgets/OnlineIndicator'
import './UsersTable.css'

/** Legacy `getDeviceInfoString` of the users table. */
function getDeviceInfoString(deviceInfo: DeviceInfo | null | undefined): string {
  if (!deviceInfo) return ''
  if (deviceInfo.manufacturer && deviceInfo.model) return `${deviceInfo.manufacturer} ${deviceInfo.model}`
  return `${deviceInfo.osName || 'Unknown'} ${deviceInfo.osVersion || ''} ${deviceInfo.browserName || ''}`
}

/** Legacy `tables/UsersTable.vue`. */
export function UsersTable({ onEdit, onNumUsers }: { onEdit: (user: UserWithSession) => void; onNumUsers: (count: number) => void }) {
  const strings = useStrings()
  const navigate = useNavigate()
  const currentUser = useSession((s) => s.user)
  const serverSettings = useSession((s) => s.serverSettings)
  const usersOnline = usePresence((s) => s.usersOnline)
  const { data: users = [], isFetching } = useUsersWithLatestSession()
  const [isDeletingUser, setIsDeletingUser] = useState(false)
  const dateFormat = serverSettings?.dateFormat
  const timeFormat = serverSettings?.timeFormat
  const userIsRoot = isRoot(currentUser)

  // Legacy emitted `numUsers` only after `loadUsers`, not on later socket events.
  useEffect(() => {
    if (!isFetching) onNumUsers(users.length)
  }, [isFetching]) // eslint-disable-line react-hooks/exhaustive-deps
  useSocketEvent('user_added', (user) => addUpdateUserInList(user))
  useSocketEvent('user_updated', (user) => addUpdateUserInList(user))
  useSocketEvent('user_removed', (user) => removeUserFromList(user))

  const deleteUser = async (user: UserWithSession) => {
    setIsDeletingUser(true)
    try {
      const data = await api.delete<{ error?: string } | null>(`/api/users/${user.id}`)
      if (data?.error) toast.error(data.error)
      else toast.success(strings.ToastUserDeleteSuccess)
    } catch (error) {
      console.error('Failed to delete user', error)
      toast.error(strings.ToastUserDeleteFailed)
    }
    setIsDeletingUser(false)
  }

  const deleteUserClick = (user: UserWithSession) => {
    if (isDeletingUser) return
    useUiStore.getState().showConfirm({ message: getString('MessageRemoveUserWarning', [user.username]), type: 'yesNo', callback: (confirmed) => confirmed && void deleteUser(user) })
  }

  return (
    <div className="pt-2">
      <div className="text-center">
        <table id="accounts">
          <tbody>
            <tr>
              <th>{strings.LabelUsername}</th>
              <th className="w-20">{strings.LabelAccountType}</th>
              <th className="hidden lg:table-cell">{strings.LabelActivity}</th>
              <th className="w-32 hidden sm:table-cell">{strings.LabelLastSeen}</th>
              <th className="w-32 hidden sm:table-cell">{strings.LabelCreatedAt}</th>
              <th className="w-32"></th>
            </tr>
            {users.map((user) => {
              const online = usersOnline.find((u) => u.id === user.id)
              return (
                <tr key={user.id} className={cn('cursor-pointer', !user.isActive && 'bg-error/10!')} onClick={() => void navigate({ to: `/config/users/${user.id}` })}>
                  <td>
                    <div className="flex items-center">
                      <OnlineIndicator value={!!online} />
                      <p className="pl-2 truncate">{user.username}</p>
                    </div>
                  </td>
                  <td className="text-sm">{user.type}</td>
                  <td className="hidden lg:table-cell">
                    {online?.session?.displayTitle ? (
                      <div>
                        <p className="truncate text-xs">Listening: {online.session.displayTitle || ''}</p>
                        <p className="truncate text-xs text-gray-300">{getDeviceInfoString(online.session.deviceInfo as DeviceInfo | null)}</p>
                      </div>
                    ) : user.latestSession?.displayTitle ? (
                      <div>
                        <p className="truncate text-xs">Last: {user.latestSession.displayTitle || ''}</p>
                        <p className="truncate text-xs text-gray-300">{getDeviceInfoString(user.latestSession.deviceInfo)}</p>
                      </div>
                    ) : null}
                  </td>
                  <td className="text-xs font-mono hidden sm:table-cell">
                    {user.lastSeen && (
                      <Tooltip direction="top" text={formatDatetime(user.lastSeen, dateFormat, timeFormat)}>
                        {dateDistanceFromNow(user.lastSeen)}
                      </Tooltip>
                    )}
                  </td>
                  <td className="text-xs font-mono hidden sm:table-cell">
                    <Tooltip direction="top" text={formatDatetime(user.createdAt, dateFormat, timeFormat)}>
                      {formatDate(user.createdAt, dateFormat)}
                    </Tooltip>
                  </td>
                  <td className="py-0">
                    <div className="w-full flex justify-left">
                      {/* Dont show edit for non-root users */}
                      {(user.type !== 'root' || userIsRoot) && (
                        <div className="h-8 w-8 flex items-center justify-center text-white/50 hover:text-white/100 cursor-pointer" onClick={(e) => (e.stopPropagation(), onEdit(user))}>
                          <button type="button" aria-label={getString('ButtonUserEdit', [user.username])} className="material-symbols text-base">
                            edit
                          </button>
                        </div>
                      )}
                      {user.type !== 'root' && user.id !== currentUser?.id && (
                        <div className="h-8 w-8 flex items-center justify-center text-white/50 hover:text-error cursor-pointer" onClick={(e) => (e.stopPropagation(), deleteUserClick(user))}>
                          <button type="button" aria-label={getString('ButtonUserDelete', [user.username])} className="material-symbols text-base">
                            delete
                          </button>
                        </div>
                      )}
                    </div>
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    </div>
  )
}
