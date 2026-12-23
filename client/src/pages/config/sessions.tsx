import { useEffect, useState } from 'react'
import { loadOpenSessions as fetchOpenSessions, loadSessions as fetchSessions } from '@/api/sessions'
import type { ListeningSession } from '@/api/types/config'
import { useAllUsers } from '@/api/users'
import { SettingsContent } from '@/components/app/SettingsContent'
import { ListeningSessionModal } from '@/components/modals/ListeningSessionModal'
import { Checkbox } from '@/components/ui/Checkbox'
import { Dropdown } from '@/components/ui/Dropdown'
import { IconBtn } from '@/components/ui/IconBtn'
import { LoadingIndicator } from '@/components/ui/LoadingIndicator'
import { Btn } from '@/components/ui/Btn'
import { Tooltip } from '@/components/ui/Tooltip'
import { cn } from '@/lib/cn'
import { dateDistanceFromNow, elapsedPretty, elapsedPrettyLocalized, formatDatetime, secondsToTimestamp } from '@/lib/format'
import { api, ApiError } from '@/lib/http'
import { getString, useStrings } from '@/lib/i18n'
import { getDeviceInfoLines, getPlayMethodName, useStartPlaybackAtSessionTime } from '@/lib/listening-sessions'
import { toast } from '@/lib/toast'
import { useSession } from '@/stores/session'
import { useUiStore } from '@/stores/ui'
import './sessions.css'

type SelectableSession = ListeningSession & { selected: boolean }
const itemsPerPageOptions = [10, 25, 50, 100]

function DeviceLines({ session }: { session: ListeningSession }) {
  return (
    <p className="text-xs truncate">
      {getDeviceInfoLines(session.deviceInfo).map((line, index) => (
        <span key={index}>
          {index > 0 && <br />}
          {line}
        </span>
      ))}
    </p>
  )
}

function UpdatedAt({ session, dateFormat, timeFormat }: { session: ListeningSession; dateFormat?: string; timeFormat?: string }) {
  return (
    <td className="text-center hidden sm:table-cell">
      {session.updatedAt && (
        <Tooltip direction="top" text={formatDatetime(session.updatedAt, dateFormat, timeFormat)}>
          <p className="text-xs text-gray-200">{dateDistanceFromNow(session.updatedAt)}</p>
        </Tooltip>
      )}
    </td>
  )
}

/** Legacy `pages/config/sessions.vue`: all listening sessions (filter, sort, page, batch delete) plus the open ones. */
export function Page() {
  const strings = useStrings()
  const serverSettings = useSession((s) => s.serverSettings)
  const users = useAllUsers().data ?? []
  const startPlayback = useStartPlaybackAtSessionTime()
  const [loading, setLoading] = useState(false)
  const [showSessionModal, setShowSessionModal] = useState(false)
  const [selectedSession, setSelectedSession] = useState<ListeningSession | null>(null)
  const [listeningSessions, setListeningSessions] = useState<SelectableSession[]>([])
  const [openListeningSessions, setOpenListeningSessions] = useState<ListeningSession[]>([])
  const [openShareListeningSessions, setOpenShareListeningSessions] = useState<ListeningSession[]>([])
  const [numPages, setNumPages] = useState(0)
  const [total, setTotal] = useState(0)
  const [currentPage, setCurrentPage] = useState(0)
  const [itemsPerPage, setItemsPerPage] = useState(10)
  const [userFilter, setUserFilter] = useState<string | null>(null)
  const [selectedUser, setSelectedUser] = useState('')
  const [sortBy, setSortBy] = useState('updatedAt')
  const [sortDesc, setSortDesc] = useState(true)
  const [deletingSessions, setDeletingSessions] = useState(false)
  const dateFormat = serverSettings?.dateFormat
  const timeFormat = serverSettings?.timeFormat

  const numSelected = listeningSessions.filter((s) => s.selected).length
  const isAllSelected = numSelected === listeningSessions.length
  const filteredUserUsername = userFilter ? users.find((u) => u.id === userFilter)?.username || null : null

  // `/api/sessions/open` has no user filter. Share sessions belong to no user (upstream #5766).
  const shownOpenSessions = userFilter ? openListeningSessions.filter((s) => s.userId === userFilter) : openListeningSessions
  const shownShareSessions = userFilter ? [] : openShareListeningSessions

  // `overrides` carry values the legacy code had already assigned to `this` before calling `loadSessions`.
  const loadSessions = async (page: number, overrides: { itemsPerPage?: number; sortBy?: string; sortDesc?: boolean; selectedUser?: string } = {}) => {
    setLoading(true)
    const data = await fetchSessions({ page, itemsPerPage: overrides.itemsPerPage ?? itemsPerPage, sort: overrides.sortBy ?? sortBy, desc: overrides.sortDesc ?? sortDesc, user: overrides.selectedUser ?? selectedUser })
    setLoading(false)
    if (!data) return void toast.error(strings.ToastFailedToLoadData)
    setNumPages(data.numPages)
    setTotal(data.total)
    setCurrentPage(data.page)
    setListeningSessions(data.sessions.map((ls) => ({ ...ls, selected: false })))
    setUserFilter(data.userId ?? null)
  }

  const loadOpenSessions = async () => {
    const data = await fetchOpenSessions()
    if (!data) return void toast.error(strings.ToastFailedToLoadData)
    setOpenListeningSessions(data.sessions)
    setOpenShareListeningSessions(data.shareSessions)
  }

  useEffect(() => {
    void loadSessions(0)
    void loadOpenSessions()
    // Runs once on mount, like legacy `mounted`.
  }, [])

  const sortColumn = (column: string) => {
    const desc = sortBy === column ? !sortDesc : sortDesc
    setSortBy(column)
    setSortDesc(desc)
    void loadSessions(currentPage, { sortBy: column, sortDesc: desc })
  }
  const isSortSelected = (column: string) => sortBy === column
  const sortArrow = (column: string, extra = '') => <span className={cn('material-symbols text-base pl-px', !isSortSelected(column) && 'opacity-0 group-hover:opacity-30', extra)}>{sortDesc ? 'arrow_drop_down' : 'arrow_drop_up'}</span>

  const removeSelectedSessions = async () => {
    if (!numSelected) return
    setDeletingSessions(true)
    const isAllSessions = isAllSelected
    const ids = listeningSessions.filter((s) => s.selected).map((s) => s.id)
    try {
      await api.post('/api/sessions/batch/delete', { sessions: ids })
      if (isAllSessions) {
        // If all sessions were removed from the current page then go to the previous page
        await loadSessions(currentPage > 0 ? currentPage - 1 : currentPage)
      } else {
        // Filter out the deleted sessions
        setListeningSessions((list) => list.filter((ls) => !ids.includes(ls.id)))
      }
    } catch (error) {
      toast.error((error instanceof ApiError && typeof error.data === 'string' && error.data) || strings.ToastRemoveFailed)
    }
    setDeletingSessions(false)
  }

  const removeSessionsClick = () => {
    if (!numSelected) return
    useUiStore.getState().showConfirm({ message: getString('MessageConfirmRemoveListeningSessions', [numSelected]), type: 'yesNo', callback: (confirmed) => confirmed && void removeSelectedSessions() })
  }

  const setSelection = (session: SelectableSession, selected: boolean) => setListeningSessions((list) => list.map((s) => (s.id === session.id ? { ...s, selected } : s)))

  const removedSession = () => {
    // If on last page and this was the last session then load prev page
    if (currentPage == numPages - 1) {
      const newNumPages = Math.ceil((total - 1) / itemsPerPage)
      if (newNumPages < numPages) return void loadSessions(currentPage - 1)
    }
    void loadSessions(currentPage)
  }

  const showSession = (session: ListeningSession) => {
    setSelectedSession(session)
    setShowSessionModal(true)
  }

  const clickSessionRow = (session: SelectableSession) => (numSelected > 0 ? setSelection(session, !session.selected) : showSession(session))

  const userItems = [{ value: '', text: strings.LabelAllUsers }, ...users.map((u) => ({ value: u.id, text: u.username }))]

  const timeCell = (session: ListeningSession, extra = '') => (
    <td
      className={cn('text-center hover:underline', extra)}
      onClick={(e) => {
        e.stopPropagation()
        void startPlayback(session)
      }}
    >
      <p className="text-xs font-mono">{secondsToTimestamp(session.currentTime)}</p>
    </td>
  )

  return (
    <div>
      <SettingsContent headerText={strings.HeaderListeningSessions}>
        <div className="flex justify-end mb-2">
          <Dropdown
            value={selectedUser}
            items={userItems}
            label={strings.LabelFilterByUser}
            small
            className="max-w-48"
            onChange={(v) => {
              const user = String(v)
              setSelectedUser(user)
              void loadSessions(0, { selectedUser: user })
            }}
          />
        </div>

        {listeningSessions.length ? (
          <div className="block max-w-full relative">
            <div className="overflow-x-auto">
              <table className="userSessionsTable">
                <tbody>
                  <tr className="bg-primary/40">
                    <th className="w-6 min-w-6 text-left hidden md:table-cell h-11">
                      <Checkbox value={isAllSelected} partial={numSelected > 0 && !isAllSelected} small checkboxBg="bg" ariaLabel="Select all" onChange={(v) => setListeningSessions((list) => list.map((s) => ({ ...s, selected: v })))} />
                    </th>
                    {numSelected > 0 && (
                      <th className="grow text-left" colSpan={7}>
                        <div className="flex items-center">
                          <p>{getString('MessageSelected', [numSelected])}</p>
                          <div className="grow" />
                          <Btn small color="bg-error" loading={deletingSessions} onClick={removeSessionsClick}>
                            {strings.ButtonRemove}
                          </Btn>
                        </div>
                      </th>
                    )}
                    {!numSelected && (
                      <>
                        <th className="grow sm:grow-0 sm:w-48 sm:max-w-48 text-left group cursor-pointer" onClick={() => sortColumn('displayTitle')}>
                          <div className="inline-flex items-center">
                            {strings.LabelItem} {sortArrow('displayTitle')}
                          </div>
                        </th>
                        <th className="w-20 min-w-20 text-left hidden md:table-cell">{strings.LabelUser}</th>
                        <th className="w-26 min-w-26 text-left hidden md:table-cell group cursor-pointer" onClick={() => sortColumn('playMethod')}>
                          <div className="inline-flex items-center">
                            {strings.LabelPlayMethod} {sortArrow('playMethod')}
                          </div>
                        </th>
                        <th className="w-32 min-w-32 text-left hidden sm:table-cell">{strings.LabelDeviceInfo}</th>
                        <th className="w-24 min-w-24 sm:w-32 sm:min-w-32 group cursor-pointer" onClick={() => sortColumn('timeListening')}>
                          <div className="inline-flex items-center">
                            {strings.LabelTimeListened} {sortArrow('timeListening', 'hidden sm:inline-block')}
                          </div>
                        </th>
                        <th className="w-24 min-w-24 group cursor-pointer" onClick={() => sortColumn('currentTime')}>
                          <div className="inline-flex items-center">
                            {strings.LabelLastTime} {sortArrow('currentTime', 'hidden sm:inline-block')}
                          </div>
                        </th>
                        <th className="grow hidden sm:table-cell cursor-pointer group" onClick={() => sortColumn('updatedAt')}>
                          <div className="inline-flex items-center">
                            {strings.LabelLastUpdate} {sortArrow('updatedAt')}
                          </div>
                        </th>
                      </>
                    )}
                  </tr>

                  {listeningSessions.map((session) => (
                    <tr key={session.id} className={cn('cursor-pointer', session.selected && 'selected')} onClick={() => clickSessionRow(session)}>
                      <td className="hidden md:table-cell py-1 max-w-6 relative">
                        <Checkbox value={session.selected} small checkboxBg="bg" ariaLabel={`Select ${session.displayTitle}`} onChange={(v) => setSelection(session, v)} />
                        {/* overlay of the checkbox so that the entire box is clickable */}
                        <div
                          className="absolute inset-0 w-full h-full"
                          onClick={(e) => {
                            e.stopPropagation()
                            setSelection(session, !session.selected)
                          }}
                        />
                      </td>
                      <td className="py-1 grow sm:grow-0 sm:w-48 sm:max-w-48">
                        <p className="text-xs text-gray-200 truncate">{session.displayTitle}</p>
                        <p className="text-xs text-gray-400 truncate">{session.displayAuthor}</p>
                      </td>
                      <td className="hidden md:table-cell w-20 min-w-20">
                        <p className="text-xs">{filteredUserUsername ?? (session.user ? session.user.username : 'N/A')}</p>
                      </td>
                      <td className="hidden md:table-cell w-26 min-w-26">
                        <p className="text-xs">{getPlayMethodName(session.playMethod)}</p>
                      </td>
                      <td className="hidden sm:table-cell max-w-32 min-w-32">
                        <DeviceLines session={session} />
                      </td>
                      <td className="text-center w-24 min-w-24 sm:w-32 sm:min-w-32">
                        <p className="text-xs font-mono">{elapsedPrettyLocalized(session.timeListening)}</p>
                      </td>
                      {timeCell(session, 'w-24 min-w-24')}
                      <UpdatedAt session={session} dateFormat={dateFormat} timeFormat={timeFormat} />
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {/* table bottom options */}
            <div className="flex items-center my-2">
              <div className="grow" />
              <div className="hidden sm:inline-flex items-center">
                <p className="text-sm whitespace-nowrap">{strings.LabelRowsPerPage}</p>
                <Dropdown
                  value={itemsPerPage}
                  items={itemsPerPageOptions}
                  small
                  className="w-24 mx-2"
                  onChange={(v) => {
                    setItemsPerPage(Number(v))
                    void loadSessions(0, { itemsPerPage: Number(v) })
                  }}
                />
              </div>
              <div className="inline-flex items-center">
                <p className="text-sm mx-2">{getString('LabelPaginationPageXOfY', [currentPage + 1, numPages])}</p>
                <IconBtn icon="arrow_back_ios_new" size={9} iconFontSize="1rem" className="mx-1" ariaLabel={strings.ButtonPrevious} disabled={currentPage === 0} onClick={() => void loadSessions(currentPage - 1)} />
                <IconBtn icon="arrow_forward_ios" size={9} iconFontSize="1rem" className="mx-1" ariaLabel={strings.ButtonNext} disabled={currentPage >= numPages - 1} onClick={() => void loadSessions(currentPage + 1)} />
              </div>
            </div>

            {(deletingSessions || loading) && (
              <div className="absolute inset-0 w-full h-full flex items-center justify-center">
                <LoadingIndicator />
              </div>
            )}
          </div>
        ) : (
          <p className="text-white/50">{strings.MessageNoListeningSessions}</p>
        )}

        {shownOpenSessions.length > 0 && (
          <>
            <div className="w-full my-8 h-px bg-white/10" />

            {/* open listening sessions table */}
            <p className="text-lg my-4">{strings.HeaderOpenListeningSessions}</p>
            <div className="block max-w-full">
              <table className="userSessionsTable">
                <tbody>
                  <tr className="bg-primary/40">
                    <th className="w-48 min-w-48 text-left">{strings.LabelItem}</th>
                    <th className="w-20 min-w-20 text-left hidden md:table-cell">{strings.LabelUser}</th>
                    <th className="w-32 min-w-32 text-left hidden md:table-cell">{strings.LabelPlayMethod}</th>
                    <th className="w-32 min-w-32 text-left hidden sm:table-cell">{strings.LabelDeviceInfo}</th>
                    <th className="w-32 min-w-32">{strings.LabelTimeListened}</th>
                    <th className="w-16 min-w-16">{strings.LabelLastTime}</th>
                    <th className="grow hidden sm:table-cell">{strings.LabelLastUpdate}</th>
                  </tr>

                  {shownOpenSessions.map((session) => (
                    <tr key={`open-${session.id}`} className="cursor-pointer" onClick={() => showSession(session)}>
                      <td className="py-1 max-w-48">
                        <p className="text-xs text-gray-200 truncate">{session.displayTitle}</p>
                        <p className="text-xs text-gray-400 truncate">{session.displayAuthor}</p>
                      </td>
                      <td className="hidden md:table-cell">
                        <p className="text-xs">{session.user ? session.user.username : 'N/A'}</p>
                      </td>
                      <td className="hidden md:table-cell">
                        <p className="text-xs">{getPlayMethodName(session.playMethod)}</p>
                      </td>
                      <td className="hidden sm:table-cell max-w-32 min-w-32">
                        <DeviceLines session={session} />
                      </td>
                      <td className="text-center">
                        <p className="text-xs font-mono">{elapsedPretty(session.timeListening)}</p>
                      </td>
                      {timeCell(session)}
                      <UpdatedAt session={session} dateFormat={dateFormat} timeFormat={timeFormat} />
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}

        {shownShareSessions.length > 0 && (
          <>
            <div className="w-full my-8 h-px bg-white/10" />

            {/* open share listening sessions table */}
            <p className="text-lg my-4">Open Share Listening Sessions</p>
            <div className="block max-w-full">
              <table className="userSessionsTable">
                <tbody>
                  <tr className="bg-primary/40">
                    <th className="w-48 min-w-48 text-left">{strings.LabelItem}</th>
                    <th className="w-20 min-w-20 text-left hidden md:table-cell">{strings.LabelUser}</th>
                    <th className="w-32 min-w-32 text-left hidden md:table-cell">{strings.LabelPlayMethod}</th>
                    <th className="w-32 min-w-32 text-left hidden sm:table-cell">{strings.LabelDeviceInfo}</th>
                    <th className="w-16 min-w-16">{strings.LabelLastTime}</th>
                    <th className="grow hidden sm:table-cell">{strings.LabelLastUpdate}</th>
                  </tr>

                  {shownShareSessions.map((session) => (
                    <tr key={`open-${session.id}`} className="cursor-pointer" onClick={() => showSession(session)}>
                      <td className="py-1 max-w-48">
                        <p className="text-xs text-gray-200 truncate">{session.displayTitle}</p>
                        <p className="text-xs text-gray-400 truncate">{session.displayAuthor}</p>
                      </td>
                      <td className="hidden md:table-cell"></td>
                      <td className="hidden md:table-cell">
                        <p className="text-xs">{getPlayMethodName(session.playMethod)}</p>
                      </td>
                      <td className="hidden sm:table-cell max-w-32 min-w-32">
                        <DeviceLines session={session} />
                      </td>
                      {timeCell(session)}
                      <UpdatedAt session={session} dateFormat={dateFormat} timeFormat={timeFormat} />
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </SettingsContent>

      <ListeningSessionModal open={showSessionModal} onOpenChange={setShowSessionModal} session={selectedSession} onRemovedSession={removedSession} onClosedSession={() => void loadOpenSessions()} />
    </div>
  )
}
