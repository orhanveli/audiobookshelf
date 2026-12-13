import { Link, useParams } from '@tanstack/react-router'
import { useEffect, useState } from 'react'
import { useUser } from '@/api/users'
import type { ListeningSession, SessionsPage } from '@/api/types/config'
import { ListeningSessionModal } from '@/components/modals/ListeningSessionModal'
import { IconBtn } from '@/components/ui/IconBtn'
import { Tooltip } from '@/components/ui/Tooltip'
import { OnlineIndicator } from '@/components/widgets/OnlineIndicator'
import { dateDistanceFromNow, elapsedPrettyLocalized, formatDatetime, secondsToTimestamp } from '@/lib/format'
import { api } from '@/lib/http'
import { getString, useStrings } from '@/lib/i18n'
import { getDeviceInfoLines, getPlayMethodName, useStartPlaybackAtSessionTime } from '@/lib/listening-sessions'
import { toast } from '@/lib/toast'
import { usePresence } from '@/stores/presence'
import { useSession } from '@/stores/session'
import '../../sessions.css'

const ITEMS_PER_PAGE = 10

/** Legacy `pages/config/users/_id/sessions.vue`: one user's listening sessions, paged. */
export function UserSessionsPage({ id }: { id: string }) {
  const strings = useStrings()
  const { data: user } = useUser(id)
  const serverSettings = useSession((s) => s.serverSettings)
  const online = usePresence((s) => s.usersOnline.some((u) => u.id === id))
  const [selectedSession, setSelectedSession] = useState<ListeningSession | null>(null)
  const [showSessionModal, setShowSessionModal] = useState(false)
  const startPlayback = useStartPlaybackAtSessionTime()
  const [listeningSessions, setListeningSessions] = useState<ListeningSession[]>([])
  const [numPages, setNumPages] = useState(0)
  const [total, setTotal] = useState(0)
  const [currentPage, setCurrentPage] = useState(0)

  const loadSessions = async (page: number) => {
    let data: SessionsPage | null
    try {
      data = await api.get<SessionsPage>(`/api/users/${id}/listening-sessions`, { query: { page, itemsPerPage: ITEMS_PER_PAGE } })
    } catch (error) {
      console.error('Failed to load listening sesions', error)
      data = null
    }
    if (!data) return void toast.error(strings.ToastFailedToLoadData)
    setNumPages(data.numPages)
    setTotal(data.total)
    setCurrentPage(data.page)
    setListeningSessions(data.sessions)
  }
  useEffect(() => void loadSessions(0), []) // eslint-disable-line react-hooks/exhaustive-deps

  if (!user) return null
  const dateFormat = serverSettings?.dateFormat
  const timeFormat = serverSettings?.timeFormat

  const removedSession = () => {
    // If on last page and this was the last session then load prev page
    if (currentPage == numPages - 1) {
      const newNumPages = Math.ceil((total - 1) / ITEMS_PER_PAGE)
      if (newNumPages < numPages) return void loadSessions(currentPage - 1)
    }
    void loadSessions(currentPage)
  }

  return (
    <div className="w-full h-full">
      <div className="bg-bg rounded-md shadow-lg border border-white/5 p-0 sm:p-4 mb-8">
        <Link to="/config/users/$id" params={{ id: user.id }} className="text-white/70 hover:text-white/100 hover:bg-white/5 cursor-pointer rounded-full px-2 sm:px-0">
          <div className="flex items-center">
            <div className="h-10 w-10 flex items-center justify-center">
              <span className="material-symbols text-2xl">arrow_back</span>
            </div>
            <p className="pl-1">{strings.LabelBackToUser}</p>
          </div>
        </Link>
        <div className="flex items-center mb-2 mt-4 px-2 sm:px-0">
          <OnlineIndicator value={online} />
          <h1 className="text-xl pl-2">{user.username}</h1>
        </div>
        <div className="w-full h-px bg-white/10 my-2" />
        <div className="py-2">
          <h1 className="text-lg mb-2 text-white/90 px-2 sm:px-0">{strings.HeaderListeningSessions}</h1>
          {listeningSessions.length ? (
            <div>
              <div className="overflow-x-auto">
                <table className="userSessionsTable">
                  <tbody>
                    <tr className="bg-primary/40">
                      <th className="w-48 min-w-48 text-left">{strings.LabelItem}</th>
                      <th className="w-32 min-w-32 text-left hidden md:table-cell">{strings.LabelPlayMethod}</th>
                      <th className="w-32 min-w-32 text-left hidden sm:table-cell">{strings.LabelDeviceInfo}</th>
                      <th className="w-32 min-w-32">{strings.LabelTimeListened}</th>
                      <th className="w-16 min-w-16">{strings.LabelLastTime}</th>
                      <th className="grow hidden sm:table-cell">{strings.LabelLastUpdate}</th>
                    </tr>
                    {listeningSessions.map((session) => (
                      <tr
                        key={session.id}
                        className="cursor-pointer"
                        onClick={() => {
                          setSelectedSession(session)
                          setShowSessionModal(true)
                        }}
                      >
                        <td className="py-1 max-w-48">
                          <p className="text-xs text-gray-200 truncate">{session.displayTitle}</p>
                          <p className="text-xs text-gray-400 truncate">{session.displayAuthor}</p>
                        </td>
                        <td className="hidden md:table-cell">
                          <p className="text-xs">{getPlayMethodName(session.playMethod)}</p>
                        </td>
                        <td className="hidden sm:table-cell min-w-32 max-w-32">
                          <p className="text-xs truncate">
                            {getDeviceInfoLines(session.deviceInfo).map((line, index) => (
                              <span key={index}>
                                {index > 0 && <br />}
                                {line}
                              </span>
                            ))}
                          </p>
                        </td>
                        <td className="text-center">
                          <p className="text-xs font-mono">{elapsedPrettyLocalized(session.timeListening)}</p>
                        </td>
                        <td
                          className="text-center hover:underline"
                          onClick={(e) => {
                            e.stopPropagation()
                            void startPlayback(session)
                          }}
                        >
                          <p className="text-xs font-mono">{secondsToTimestamp(session.currentTime)}</p>
                        </td>
                        <td className="text-center hidden sm:table-cell">
                          {session.updatedAt && (
                            <Tooltip direction="top" text={formatDatetime(session.updatedAt, dateFormat, timeFormat)}>
                              <p className="text-xs text-gray-200">{dateDistanceFromNow(session.updatedAt)}</p>
                            </Tooltip>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div className="flex items-center justify-end py-1">
                <IconBtn icon="arrow_back_ios_new" size={7} iconFontSize="1rem" className="mx-1" ariaLabel={strings.ButtonPrevious} disabled={currentPage === 0} onClick={() => void loadSessions(currentPage - 1)} />
                <p className="text-sm mx-1">{getString('LabelPaginationPageXOfY', [currentPage + 1, numPages])}</p>
                <IconBtn icon="arrow_forward_ios" size={7} iconFontSize="1rem" className="mx-1" ariaLabel={strings.ButtonNext} disabled={currentPage >= numPages - 1} onClick={() => void loadSessions(currentPage + 1)} />
              </div>
            </div>
          ) : (
            <p className="text-white/50">No sessions yet...</p>
          )}
        </div>
      </div>
      <ListeningSessionModal open={showSessionModal} onOpenChange={setShowSessionModal} session={selectedSession} onRemovedSession={removedSession} />
    </div>
  )
}

export function Page() {
  const { id } = useParams({ strict: false }) as { id: string }
  return <UserSessionsPage id={id} />
}
