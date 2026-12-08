import { Link, useParams } from '@tanstack/react-router'
import { useBookCoverAspectRatio } from '@/api/libraries'
import { useUser, useUserListeningSessions, useUserListeningStats } from '@/api/users'
import { PreviewCover } from '@/components/covers/PreviewCover'
import { Btn } from '@/components/ui/Btn'
import { TextInputWithLabel } from '@/components/ui/TextInputWithLabel'
import { Tooltip } from '@/components/ui/Tooltip'
import { OnlineIndicator } from '@/components/widgets/OnlineIndicator'
import { getLibraryItemCoverSrcById } from '@/lib/covers'
import { dateDistanceFromNow, elapsedPrettyExtended, formatDatetime } from '@/lib/format'
import { useStrings } from '@/lib/i18n'
import { usePresence } from '@/stores/presence'
import { useSession } from '@/stores/session'
import '../user.css'

/** Legacy `pages/config/users/_id/index.vue`; the route loader has already fetched the user (a failure redirected to `/config/users`). */
export function UserPage({ id }: { id: string }) {
  const strings = useStrings()
  const { data: user } = useUser(id)
  const sessions = useUserListeningSessions(id, 0, 10).data ?? {}
  const stats = useUserListeningStats(id).data ?? {}
  const serverSettings = useSession((s) => s.serverSettings)
  const online = usePresence((s) => s.usersOnline.some((u) => u.id === id))
  const bookCoverAspectRatio = useBookCoverAspectRatio()
  if (!user) return null
  const dateFormat = serverSettings?.dateFormat
  const timeFormat = serverSettings?.timeFormat
  // Legacy sorted the user's own array in place; sort a copy.
  const mediaProgress = [...user.mediaProgress].sort((a, b) => b.lastUpdate - a.lastUpdate)
  const latestSession = sessions.sessions?.length ? sessions.sessions[0] : null
  const timeListenedToday = stats.today || 0

  return (
    <div className="w-full h-full">
      <div className="bg-bg rounded-md shadow-lg border border-white/5 p-0 sm:p-4 mb-8">
        <Link to="/config/users" className="text-white/70 hover:text-white/100 hover:bg-white/5 cursor-pointer rounded-full px-2 sm:px-0">
          <div className="flex items-center">
            <div className="h-10 w-10 flex items-center justify-center">
              <span className="material-symbols text-2xl">arrow_back</span>
            </div>
            <p className="pl-1">{strings.LabelAllUsers}</p>
          </div>
        </Link>
        <div className="flex items-center mb-2 mt-4 px-2 sm:px-0">
          <OnlineIndicator value={online} />
          <h1 className="text-xl pl-2">{user.username}</h1>
        </div>
        {user.token && (
          <div className="text-xs space-y-2 mt-4">
            <TextInputWithLabel label="Legacy API Token" value={user.token} readonly showCopy />

            {/* HTML from the i18n strings, as legacy `v-html`. */}
            <p className="text-warning" dangerouslySetInnerHTML={{ __html: strings.MessageAuthenticationLegacyTokenWarning }} />
          </div>
        )}
        <div className="w-full h-px bg-white/10 my-2" />
        <div className="py-2">
          <h1 className="text-lg mb-2 text-white/90 px-2 sm:px-0">{strings.HeaderListeningStats}</h1>
          <div className="flex items-center">
            <p className="text-sm text-gray-300">
              {sessions.total} {strings.HeaderListeningSessions}
            </p>
            <Btn to={`/config/users/${user.id}/sessions`} className="text-xs mx-2" paddingX={1.5} paddingY={1}>
              {strings.ButtonViewAll}
            </Btn>
          </div>
          <p className="text-sm text-gray-300">
            {strings.LabelTotalTimeListened}:&nbsp;
            <span className="font-mono text-base">{elapsedPrettyExtended(stats.totalTime || 0)}</span>
          </p>
          {timeListenedToday > 0 && (
            <p className="text-sm text-gray-300">
              {strings.LabelTimeListenedToday}:&nbsp;
              <span className="font-mono text-base">{elapsedPrettyExtended(timeListenedToday)}</span>
            </p>
          )}

          {latestSession && (
            <div className="mt-4">
              <h1 className="text-lg mb-2 text-white/90 px-2 sm:px-0">{strings.HeaderLastListeningSession}</h1>
              <p className="text-sm text-gray-300">
                <strong>{latestSession.displayTitle}</strong> {dateDistanceFromNow(latestSession.updatedAt)} for <span className="font-mono text-base">{elapsedPrettyExtended(latestSession.timeListening)}</span>
              </p>
            </div>
          )}
        </div>
        <div className="w-full h-px bg-white/10 my-2" />
        <div className="py-2">
          <h1 className="text-lg mb-2 text-white/90 px-2 sm:px-0">{strings.HeaderSavedMediaProgress}</h1>

          {mediaProgress.length ? (
            <table className="userAudiobooksTable">
              <tbody>
                <tr className="bg-primary/40">
                  <th className="w-16 text-left">{strings.LabelItem}</th>
                  <th className="text-left"></th>
                  <th className="w-32">{strings.LabelProgress}</th>
                  <th className="w-40 hidden sm:table-cell">{strings.LabelStartedAt}</th>
                  <th className="w-40 hidden sm:table-cell">{strings.LabelLastUpdate}</th>
                </tr>
                {mediaProgress.map((item) => (
                  <tr key={item.id} className={!item.isFinished ? '' : 'isFinished'}>
                    <td>
                      {item.coverPath ? (
                        <PreviewCover width={50} src={getLibraryItemCoverSrcById(item.libraryItemId, item.mediaUpdatedAt)} bookCoverAspectRatio={bookCoverAspectRatio} showResolution={false} />
                      ) : (
                        <div className="bg-primary flex items-center justify-center text-center text-xs text-gray-400 p-1" style={{ width: '50px', height: 50 * bookCoverAspectRatio + 'px' }}>
                          No Cover
                        </div>
                      )}
                    </td>
                    <td>
                      <p>{item.displayTitle || 'Unknown'}</p>
                      {item.displaySubtitle && <p className="text-white/50 text-sm font-sans">{item.displaySubtitle}</p>}
                    </td>
                    <td className="text-center">
                      <p className="text-sm">{Math.floor(item.progress * 100)}%</p>
                    </td>
                    <td className="text-center hidden sm:table-cell">
                      {item.startedAt && (
                        <Tooltip direction="top" text={formatDatetime(item.startedAt, dateFormat, timeFormat)}>
                          <p className="text-sm">{dateDistanceFromNow(item.startedAt)}</p>
                        </Tooltip>
                      )}
                    </td>
                    <td className="text-center hidden sm:table-cell">
                      {item.lastUpdate && (
                        <Tooltip direction="top" text={formatDatetime(item.lastUpdate, dateFormat, timeFormat)}>
                          <p className="text-sm">{dateDistanceFromNow(item.lastUpdate)}</p>
                        </Tooltip>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <p className="text-white/50">{strings.MessageNoMediaProgress}</p>
          )}
        </div>
      </div>
    </div>
  )
}

export function Page() {
  const { id } = useParams({ strict: false }) as { id: string }
  return <UserPage id={id} />
}
