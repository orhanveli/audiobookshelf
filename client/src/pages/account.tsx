import { useNavigate } from '@tanstack/react-router'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { logout as postLogout } from '@/api/auth'
import { queryClient } from '@/api/query-client'
import type { AuthSession, AuthSessionsPage } from '@/api/types/account'
import type { EReaderDevice } from '@/api/types/user'
import { SettingsContent } from '@/components/app/SettingsContent'
import { UserEReaderDeviceModal } from '@/components/modals/emails/UserEReaderDeviceModal'
import { Btn } from '@/components/ui/Btn'
import { Dropdown } from '@/components/ui/Dropdown'
import { IconBtn } from '@/components/ui/IconBtn'
import { TextInputWithLabel } from '@/components/ui/TextInputWithLabel'
import { Tooltip } from '@/components/ui/Tooltip'
import { browser } from '@/lib/browser'
import { dateDistanceFromNow, formatDatetime } from '@/lib/format'
import { ApiError, api } from '@/lib/http'
import { getString, languageCodeOptions, setLanguageCode, useLanguage, useStrings } from '@/lib/i18n'
import { disconnectSocket } from '@/lib/socket'
import { toast } from '@/lib/toast'
import { usePlayerStore } from '@/stores/player'
import { useSession } from '@/stores/session'
import { useUiStore } from '@/stores/ui'

const itemsPerPage = 10

/** Legacy `getSessionDeviceLabel`: "model / os version / browser", else the user agent. */
function getSessionDeviceLabel(session: AuthSession): string {
  const deviceInfo = session.deviceInfo
  if (!deviceInfo) return session.userAgent || '-'
  const parts: string[] = []
  if (deviceInfo.model) parts.push(deviceInfo.model)
  if (deviceInfo.osName) parts.push(`${deviceInfo.osName}${deviceInfo.osVersion ? ` ${deviceInfo.osVersion}` : ''}`)
  if (deviceInfo.browserName) parts.push(deviceInfo.browserName)
  return parts.join(' / ') || session.userAgent || '-'
}

/** Legacy `pages/account.vue`. */
export function Page() {
  const strings = useStrings()
  const navigate = useNavigate()
  const streaming = usePlayerStore((s) => !!s.streamLibraryItem)
  const user = useSession((s) => s.user)
  const serverSettings = useSession((s) => s.serverSettings)
  const usertype = user?.type
  const isRoot = usertype === 'root'
  const isGuest = usertype === 'guest'
  const showChangePasswordForm = !isGuest && (serverSettings?.authActiveAuthMethods || []).includes('local')
  const showEreaderTable = usertype !== 'root' && usertype !== 'admin' && !!user?.permissions?.createEreader

  const [selectedLanguage, setSelectedLanguage] = useState(() => useLanguage.getState().current)
  const [password, setPassword] = useState<string | null>(null)
  const [newPassword, setNewPassword] = useState<string | null>(null)
  const [confirmPassword, setConfirmPassword] = useState<string | null>(null)
  const [changingPassword, setChangingPassword] = useState(false)
  const [loggingOut, setLoggingOut] = useState(false)
  const [ereaderDevices, setEreaderDevices] = useState<EReaderDevice[]>(() => useSession.getState().ereaderDevices || [])
  const [deletingDeviceName, setDeletingDeviceName] = useState<string | null>(null)
  const [selectedEReaderDevice, setSelectedEReaderDevice] = useState<EReaderDevice | null>(null)
  const [showEReaderDeviceModal, setShowEReaderDeviceModal] = useState(false)
  const [authSessions, setAuthSessions] = useState<AuthSession[]>([])
  const [authSessionsPage, setAuthSessionsPage] = useState(0)
  const [authSessionsNumPages, setAuthSessionsNumPages] = useState(0)
  const [loadingAuthSessions, setLoadingAuthSessions] = useState(false)
  const [deletingSessionId, setDeletingSessionId] = useState<string | null>(null)

  const revisedEreaderDevices = ereaderDevices.filter((device) => device.users?.length === 1)

  // The guard reads the latest flags, like legacy's synchronous `this.loadingAuthSessions` check.
  const sessionsState = useRef({ loading: false, numPages: 0 })
  const loadAuthSessions = async (page = 0) => {
    if (sessionsState.current.loading) return
    if (page < 0) return
    if (sessionsState.current.numPages > 0 && page > sessionsState.current.numPages - 1) return
    sessionsState.current.loading = true
    setLoadingAuthSessions(true)
    try {
      const data = await api.get<AuthSessionsPage>(`/api/me/sessions?page=${page}&itemsPerPage=${itemsPerPage}`)
      setAuthSessions(data.sessions || [])
      setAuthSessionsPage(data.page ?? page)
      sessionsState.current.numPages = data.numPages ?? 0
      setAuthSessionsNumPages(data.numPages ?? 0)
    } catch (error) {
      console.error('Failed to load sessions', error)
    } finally {
      sessionsState.current.loading = false
      setLoadingAuthSessions(false)
    }
  }

  useEffect(() => {
    if (!isGuest) void loadAuthSessions()
    // Runs once on mount, like legacy `mounted`.
  }, [])

  const logout = async (allDevices = false) => {
    disconnectSocket()
    if (localStorage.getItem('token')) localStorage.removeItem('token')
    // Legacy `libraries/setUserPlaylists([])` and `setCollections([])`.
    queryClient.removeQueries({ predicate: (q) => q.queryKey[0] === 'libraries' && (q.queryKey[2] === 'collections' || q.queryKey[2] === 'playlists') })
    setLoggingOut(true)
    try {
      const logoutPayload = await postLogout(allDevices)
      const redirectUrl = logoutPayload?.redirect_url
      if (redirectUrl) browser.assign(redirectUrl)
      // With OpenID auto launch, a plain /login would log the user in again (upstream #5313).
      else void navigate({ to: '/login', search: { autoLaunch: '0' } })
    } catch (error) {
      console.error(error)
    } finally {
      setLoggingOut(false)
    }
  }

  const resetForm = () => {
    setPassword(null)
    setNewPassword(null)
    setConfirmPassword(null)
  }

  const submitChangePassword = async (e: FormEvent) => {
    e.preventDefault()
    if (newPassword !== confirmPassword) return void toast.error(strings.ToastUserPasswordMismatch)
    if (password === newPassword) return void toast.error(strings.ToastUserPasswordMustChange)
    setChangingPassword(true)
    try {
      await api.patch('/api/me/password', { password, newPassword })
      toast.success(strings.ToastUserPasswordChangeSuccess)
      resetForm()
    } catch (error) {
      console.error('Failed to change password', error)
      toast.error(error instanceof ApiError && error.data && typeof error.data === 'string' ? error.data : strings.ToastUnknownError)
    } finally {
      setChangingPassword(false)
    }
  }

  const deleteDevice = async (device: EReaderDevice) => {
    setDeletingDeviceName(device.name)
    try {
      const data = await api.post<{ ereaderDevices: EReaderDevice[] }>('/api/me/ereader-devices', { ereaderDevices: revisedEreaderDevices.filter((d) => d.name !== device.name) })
      setEreaderDevices(data.ereaderDevices)
    } catch (error) {
      console.error('Failed to delete device', error)
      toast.error(strings.ToastRemoveFailed)
    } finally {
      setDeletingDeviceName(null)
    }
  }

  const deleteDeviceClick = (device: EReaderDevice) =>
    useUiStore.getState().showConfirm({
      message: getString('MessageConfirmDeleteDevice', [device.name]),
      callback: (confirmed) => {
        if (confirmed) void deleteDevice(device)
      },
      type: 'yesNo'
    })

  const deleteAuthSession = async (session: AuthSession) => {
    // Call logout instead for current session
    if (session.current) return void logout(false)
    setDeletingSessionId(session.id)
    try {
      await api.delete(`/api/me/sessions/${session.id}`)
      if (authSessions.length === 1 && authSessionsPage > 0) void loadAuthSessions(authSessionsPage - 1)
      else void loadAuthSessions(authSessionsPage)
    } catch (error) {
      console.error('Failed to delete session', error)
      toast.error(strings.ToastFailedToDelete)
    } finally {
      setDeletingSessionId(null)
    }
  }

  const deleteAuthSessionClick = (session: AuthSession) =>
    useUiStore.getState().showConfirm({
      message: getString('MessageConfirmLogoutDevice', [getSessionDeviceLabel(session)]),
      callback: (confirmed) => {
        if (confirmed) void deleteAuthSession(session)
      },
      type: 'yesNo'
    })

  return (
    <div id="page-wrapper" className={`page p-6 overflow-y-auto relative ${streaming ? 'streaming' : ''}`}>
      <div className="w-full max-w-2xl mx-auto">
        <h1 className="text-2xl">{strings.HeaderAccount}</h1>

        <div className="my-4">
          <div className="flex -mx-2">
            <div className="w-2/3 px-2">
              <TextInputWithLabel disabled value={user?.username} label={strings.LabelUsername} />
            </div>
            <div className="w-1/3 px-2">
              <TextInputWithLabel disabled value={usertype} label={strings.LabelAccountType} />
            </div>
          </div>
          <div className="py-4">
            <p className="px-1 text-sm font-semibold">{strings.LabelLanguage}</p>
            <Dropdown
              value={selectedLanguage}
              onChange={(lang) => {
                setSelectedLanguage(lang)
                void setLanguageCode(lang)
              }}
              items={languageCodeOptions}
              small
              className="max-w-48"
            />
          </div>

          <div className="w-full h-px bg-white/10 my-4" />

          {showChangePasswordForm && <p className="mb-4 text-lg">{strings.HeaderChangePassword}</p>}
          {showChangePasswordForm && (
            <form onSubmit={(e) => void submitChangePassword(e)}>
              <TextInputWithLabel value={password} onChange={setPassword} disabled={changingPassword} type="password" label={strings.LabelPassword} className="my-2" />
              <TextInputWithLabel value={newPassword} onChange={setNewPassword} disabled={changingPassword} type="password" label={strings.LabelNewPassword} className="my-2" />
              <TextInputWithLabel value={confirmPassword} onChange={setConfirmPassword} disabled={changingPassword} type="password" label={strings.LabelConfirmPassword} className="my-2" />
              <div className="flex items-center py-2">
                {isRoot && <p className="text-error py-2 text-xs">* {strings.NoteChangeRootPassword}</p>}
                <div className="grow" />
                <div style={(password && newPassword && confirmPassword) || isRoot ? undefined : { display: 'none' }}>
                  <Btn type="submit" loading={changingPassword} color="bg-success">
                    {strings.ButtonSubmit}
                  </Btn>
                </div>
              </div>
            </form>
          )}
        </div>

        {showEreaderTable && (
          <div>
            <div className="w-full h-px bg-white/10 my-4" />

            <SettingsContent
              headerText={strings.HeaderEreaderDevices}
              headerItems={
                <>
                  <div className="grow" />
                  <Btn
                    color="bg-primary"
                    small
                    onClick={() => {
                      setSelectedEReaderDevice(null)
                      setShowEReaderDeviceModal(true)
                    }}
                  >
                    {strings.ButtonAddDevice}
                  </Btn>
                </>
              }
            >
              {ereaderDevices.length ? (
                <table className="tracksTable mt-4">
                  <tbody>
                    <tr>
                      <th className="text-left">{strings.LabelName}</th>
                      <th className="text-left">{strings.LabelEmail}</th>
                      <th className="w-40"></th>
                    </tr>
                    {ereaderDevices.map((device) => (
                      <tr key={device.name}>
                        <td>
                          <p className="text-sm md:text-base text-gray-100">{device.name}</p>
                        </td>
                        <td className="text-left">
                          <p className="text-sm md:text-base text-gray-100">{device.email}</p>
                        </td>
                        <td className="w-40">
                          <div className="flex justify-end items-center h-10">
                            <IconBtn
                              icon="edit"
                              ariaLabel={strings.ButtonEdit}
                              borderless
                              size={8}
                              iconFontSize="1.1rem"
                              disabled={deletingDeviceName === device.name || device.users?.length !== 1}
                              className="mx-1"
                              onClick={() => {
                                setSelectedEReaderDevice(device)
                                setShowEReaderDeviceModal(true)
                              }}
                            />
                            <IconBtn icon="delete" ariaLabel={strings.ButtonDelete} borderless size={8} iconFontSize="1.1rem" disabled={deletingDeviceName === device.name || device.users?.length !== 1} onClick={() => deleteDeviceClick(device)} />
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              ) : (
                <div className="text-center py-4">
                  <p className="text-lg text-gray-100">{strings.MessageNoDevices}</p>
                </div>
              )}
            </SettingsContent>
          </div>
        )}

        {!isGuest && (
          <div>
            <div className="w-full h-px bg-white/10 my-4" />

            <SettingsContent headerText={strings.HeaderSessions}>
              {authSessions.length > 0 && (
                <table className="tracksTable mt-4 table-fixed w-full">
                  <tbody>
                    <tr>
                      <th className="text-left">{strings.LabelDeviceInfo}</th>
                      <th className="text-left hidden sm:table-cell w-36">{strings.LabelIpAddress}</th>
                      <th className="text-left w-30 sm:w-40">{strings.LabelLastUpdate}</th>
                      <th className="w-12"></th>
                    </tr>
                    {authSessions.map((session) => (
                      <tr key={session.id}>
                        <td className="max-w-0">
                          <div className="flex items-center gap-0.5 min-w-0">
                            <span className="text-sm text-gray-100 truncate min-w-0" title={session.userAgent ?? undefined}>
                              {getSessionDeviceLabel(session)}
                            </span>
                            {session.current && (
                              <Tooltip html direction="top" text={strings.LabelCurrent} className="inline-flex shrink-0">
                                <span className="material-symbols text-success text-sm leading-none">check</span>
                              </Tooltip>
                            )}
                          </div>
                        </td>
                        <td className="hidden sm:table-cell w-36">
                          <p className="text-sm text-gray-100 truncate" title={session.ipAddress ?? undefined}>
                            {session.ipAddress || '-'}
                          </p>
                        </td>
                        <td className="w-30 sm:w-40">
                          {!!session.updatedAt && (
                            <Tooltip direction="top" text={formatDatetime(session.updatedAt, serverSettings?.dateFormat, serverSettings?.timeFormat)}>
                              <p className="text-xs sm:text-sm text-gray-100">{dateDistanceFromNow(session.updatedAt)}</p>
                            </Tooltip>
                          )}
                        </td>
                        <td className="w-12">
                          <div className="flex justify-end items-center h-10">
                            <IconBtn icon="delete" ariaLabel={strings.ButtonDelete} borderless size={8} iconFontSize="1.1rem" disabled={deletingSessionId === session.id || loadingAuthSessions} onClick={() => deleteAuthSessionClick(session)} />
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
              {authSessionsNumPages > 1 && (
                <div className="flex items-center justify-end py-1">
                  <IconBtn icon="arrow_back_ios_new" ariaLabel={strings.ButtonPrevious} size={7} iconFontSize="1rem" className="mx-1" disabled={loadingAuthSessions || authSessionsPage === 0} onClick={() => authSessionsPage > 0 && void loadAuthSessions(authSessionsPage - 1)} />
                  <p className="text-sm mx-1">{getString('LabelPaginationPageXOfY', [authSessionsPage + 1, authSessionsNumPages])}</p>
                  <IconBtn icon="arrow_forward_ios" ariaLabel={strings.ButtonNext} size={7} iconFontSize="1rem" className="mx-1" disabled={loadingAuthSessions || authSessionsPage >= authSessionsNumPages - 1} onClick={() => authSessionsPage < authSessionsNumPages - 1 && void loadAuthSessions(authSessionsPage + 1)} />
                </div>
              )}
            </SettingsContent>
          </div>
        )}

        <div className="py-4 mt-8 flex flex-wrap gap-2">
          {!isGuest && (
            <Btn color="bg-primary flex items-center text-lg" disabled={loggingOut} onClick={() => void logout(true)}>
              <span className="material-symbols mr-4 icon-text">devices</span>
              {strings.ButtonLogoutAllDevices}
            </Btn>
          )}
          <Btn color="bg-primary flex items-center text-lg" disabled={loggingOut} onClick={() => void logout(false)}>
            <span className="material-symbols mr-4 icon-text">logout</span>
            {strings.ButtonLogout}
          </Btn>
        </div>

        <UserEReaderDeviceModal open={showEReaderDeviceModal} onOpenChange={setShowEReaderDeviceModal} existingDevices={revisedEreaderDevices} ereaderDevice={selectedEReaderDevice} onUpdate={setEreaderDevices} />
      </div>
    </div>
  )
}
