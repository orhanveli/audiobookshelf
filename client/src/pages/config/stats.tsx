import { useEffect, useRef, useState } from 'react'
import { loadMyListeningStats } from '@/api/stats'
import type { MyListeningStats } from '@/api/types/config-b'
import { SettingsContent } from '@/components/app/SettingsContent'
import { DailyListeningChart } from '@/components/stats/DailyListeningChart'
import { Heatmap } from '@/components/stats/Heatmap'
import { YearInReviewBanner } from '@/components/stats/YearInReviewBanner'
import { Btn } from '@/components/ui/Btn'
import { dateDistanceFromNow, elapsedPretty } from '@/lib/format'
import { formatNumber, useStrings } from '@/lib/i18n'
import { isAdminOrUp } from '@/lib/permissions'
import { useLibraryStore } from '@/stores/library'
import { useSession } from '@/stores/session'

/** Legacy `pages/config/stats.vue`: the signed-in user's listening stats (every user type may open it). */
export function Page() {
  const strings = useStrings()
  const user = useSession((s) => s.user)
  const currentLibraryId = useLibraryStore((s) => s.currentLibraryId)
  const [listeningStats, setListeningStats] = useState<MyListeningStats | null>(null)
  const [showYearInReviewBanner, setShowYearInReviewBanner] = useState(false)
  const started = useRef(false)
  const prevLibraryId = useRef(currentLibraryId)
  const requestSeq = useRef(0)

  // Legacy `mounted` and the `currentLibraryId` watcher (reloads when it changes to a library). StrictMode's second mount
  // run sees the same id and skips; a sequence number (not effect cleanup) drops a stale response after a library switch.
  useEffect(() => {
    const prev = prevLibraryId.current
    prevLibraryId.current = currentLibraryId
    if (started.current && (!currentLibraryId || currentLibraryId === prev)) return
    started.current = true
    const seq = ++requestSeq.current
    loadMyListeningStats()
      .catch((err) => {
        console.error('Failed to load listening sesions', err)
        return null
      })
      .then((stats) => {
        if (seq !== requestSeq.current) return
        setListeningStats(stats)
        // January and December show year in review banner
        const month = new Date().getMonth()
        if (month === 11 || month === 0) setShowYearInReviewBanner(true)
      })
  }, [currentLibraryId])

  const userItemsFinished = (user?.mediaProgress || []).filter((p) => !!p.isFinished)
  const recentSessions = listeningStats?.recentSessions || []
  const totalMinutesListening = listeningStats ? Math.round(listeningStats.totalTime / 60) : 0
  const totalDaysListened = listeningStats ? Object.values(listeningStats.days).length : 0

  const headline = [
    { icon: 'auto_stories', iconClass: 'hidden sm:block material-symbols text-5xl lg:text-6xl', pad: 'px-3', value: userItemsFinished.length, label: strings.LabelStatsItemsFinished },
    { icon: 'event', iconClass: 'hidden sm:block material-symbols text-5xl lg:text-6xl', pad: 'px-1', value: totalDaysListened, label: strings.LabelStatsDaysListened },
    { icon: 'watch_later', iconClass: 'material-symbols text-5xl lg:text-6xl', pad: 'px-1', value: totalMinutesListening, label: strings.LabelStatsMinutesListening }
  ]

  return (
    <div>
      {/* Year in review banner shown at the top in December and January */}
      {showYearInReviewBanner && <YearInReviewBanner />}
      <div className="[&>div]:mb-4!">
        <SettingsContent headerText={strings.HeaderYourStats}>
          <div className="flex justify-center">
            {headline.map((h) => (
              <div key={h.icon} className="flex p-2">
                <div className="hidden sm:block">
                  <span className={h.iconClass}>{h.icon}</span>
                </div>
                <div className={h.pad}>
                  <p className="text-4xl md:text-5xl font-bold">{formatNumber(h.value)}</p>
                  <p className="text-xs md:text-sm text-white/80">{h.label}</p>
                </div>
              </div>
            ))}
          </div>
          <div className="flex flex-col md:flex-row overflow-hidden max-w-full">
            <DailyListeningChart listeningStats={listeningStats} className="origin-top-left transform scale-75 lg:scale-100" />
            <div className="w-80 my-6 mx-auto">
              <div className="flex mb-4 items-center">
                <h1 className="text-2xl">{strings.HeaderStatsRecentSessions}</h1>
                <div className="grow" />
                {isAdminOrUp(user) && (
                  <Btn to={`/config/users/${user?.id}/sessions`} className="text-xs" paddingX={1.5} paddingY={1}>
                    {strings.ButtonViewAll}
                  </Btn>
                )}
              </div>
              {!recentSessions.length && <p>{strings.MessageNoListeningSessions}</p>}
              {recentSessions.map((item, index) => (
                <div key={item.id} className="w-full py-0.5">
                  <div className="flex items-center mb-1">
                    <p className="text-sm text-white/70 w-8">{index + 1}.&nbsp;</p>
                    <div className="w-56">
                      <p className="text-sm text-white/80 truncate">{item.mediaMetadata ? item.mediaMetadata.title : ''}</p>
                      <p className="text-xs text-white/50">{dateDistanceFromNow(item.updatedAt)}</p>
                    </div>
                    <div className="grow" />
                    <div className="w-18 text-right">
                      <p className="text-sm font-bold">{elapsedPretty(item.timeListening)}</p>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </div>
          {listeningStats && <Heatmap daysListening={listeningStats.days} className="my-2" />}
        </SettingsContent>
      </div>
      {/* Year in review banner shown at the bottom Feb - Nov */}
      {!showYearInReviewBanner && <YearInReviewBanner />}
    </div>
  )
}
