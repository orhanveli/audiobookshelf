import { Fragment } from 'react'
import type { MyListeningStats } from '@/api/types/config-b'
import { addDaysToToday, formatJsDate } from '@/lib/format'
import { formatNumber, useStrings } from '@/lib/i18n'
import { Tooltip } from '../ui/Tooltip'

const chartHeight = 288
const chartWidth = 384
const chartContentWidth = 360
const chartContentHeight = 268
const chartContentMarginLeft = chartWidth - chartContentWidth
const chartContentMarginBottom = chartHeight - chartContentHeight
const lineSpacing = chartHeight / 7
const daySpacing = chartContentWidth / 7

const angleBetweenPoints = (cx: number, cy: number, ex: number, ey: number) => ((Math.atan2(ey - cy, ex - cx) * 180) / Math.PI) * -1

/** Legacy `stats/DailyListeningChart.vue`: minutes listened over the last 7 days, plus week totals. */
export function DailyListeningChart({ listeningStats, className }: { listeningStats: MyListeningStats | null; className?: string }) {
  const strings = useStrings()
  const days = listeningStats?.days ?? {}
  const minutesFor = (date: string) => (listeningStats?.days ? Math.round((listeningStats.days[date] || 0) / 60) : 0)

  const last7Days = [6, 5, 4, 3, 2, 1, 0].map((i) => {
    const date = addDaysToToday(-i)
    return { dayOfWeekAbbr: formatJsDate(date, 'EEE'), date: formatJsDate(date, 'yyyy-MM-dd') }
  })
  const minutes = last7Days.map((d) => minutesFor(d.date))
  const mostListenedDay = Math.max(...minutes)
  const factor = Math.ceil(mostListenedDay / 5)
  // Use nearest multiple of 5 above 25
  const yAxisFactor = factor > 25 ? Math.ceil(factor / 5) * 5 : Math.max(1, factor)
  const yAxisLabels = [6, 5, 4, 3, 2, 1, 0].map((i) => i * yAxisFactor)
  const points = minutes.map((m, i) => ({ x: 4 + chartContentMarginLeft + (daySpacing + daySpacing / 14) * i, y: chartContentMarginBottom + chartHeight * ((m || 0) / (yAxisFactor * 7)) - 2 }))
  const pointLines = points.slice(1).map((next, i) => {
    const last = points[i]
    return { x: last.x + 4, y: last.y + 2, angle: angleBetweenPoints(last.x, last.y, next.x, next.y), width: Math.sqrt(Math.pow(last.x - next.x, 2) + Math.pow(last.y - next.y, 2)) - 2 }
  })
  const totalMinutesListeningThisWeek = minutes.reduce((a, b) => a + b, 0)
  const averageMinutesPerDay = Math.round(totalMinutesListeningThisWeek / 7)

  // Listening today is not required for the run, but counts when there is some.
  let daysInARow = 0
  for (;;) {
    const datestr = formatJsDate(addDaysToToday(daysInARow * -1 - 1), 'yyyy-MM-dd')
    if (!days[datestr]) {
      if (days[formatJsDate(new Date(), 'yyyy-MM-dd')]) daysInARow++
      break
    }
    daysInARow++
    if (daysInARow > 9999) {
      console.error('Overflow protection')
      daysInARow = 0
      break
    }
  }

  const summary = [
    [strings.LabelStatsWeekListening, totalMinutesListeningThisWeek, strings.LabelStatsMinutes],
    [strings.LabelStatsDailyAverage, averageMinutesPerDay, strings.LabelStatsMinutes],
    [strings.LabelStatsBestDay, mostListenedDay, strings.LabelStatsMinutes],
    [strings.LabelStatsDays, daysInARow, strings.LabelStatsInARow]
  ] as const

  return (
    <div className={`w-96 my-6 mx-auto ${className ?? ''}`}>
      <h1 className="text-2xl mb-4">{strings.HeaderStatsMinutesListeningChart}</h1>
      <div className="relative w-96 h-72">
        <div className="absolute top-0 left-0">
          {yAxisLabels.map((lbl) => (
            <div key={lbl} style={{ height: lineSpacing + 'px' }} className="flex items-center justify-end">
              <p className="text-xs font-semibold">{lbl}</p>
            </div>
          ))}
        </div>
        {points.map((point, i) => (
          <Fragment key={i}>
            <div className="absolute pointer-events-none left-0 h-px bg-white/10" style={{ top: (i + 1) * lineSpacing - lineSpacing / 2 + 'px', width: '360px', marginLeft: '24px' }} />
            <div className="absolute z-10" style={{ left: point.x + 'px', bottom: point.y + 'px' }}>
              <Tooltip text={minutes[i]} direction="top">
                <div className="h-2 w-2 bg-yellow-400 hover:bg-yellow-300 rounded-full transform duration-150 transition-transform hover:scale-125" />
              </Tooltip>
            </div>
          </Fragment>
        ))}
        {pointLines.map((line, index) => (
          <div key={`line-${index}`} className="absolute h-0.5 bg-yellow-400 origin-bottom-left pointer-events-none" style={{ width: line.width + 'px', left: line.x + 'px', bottom: line.y + 'px', transform: `rotate(${line.angle}deg)` }} />
        ))}
        <div className="absolute -bottom-2 left-0 flex ml-6">
          {last7Days.map((dayObj) => (
            <div key={dayObj.date} style={{ width: daySpacing + daySpacing / 14 + 'px' }}>
              <p className="text-sm">{dayObj.dayOfWeekAbbr}</p>
            </div>
          ))}
        </div>
      </div>
      <div className="flex justify-between pt-12">
        {summary.map(([top, value, bottom]) => (
          <div key={top}>
            <p className="text-sm text-center">{top}</p>
            <p className="text-5xl font-semibold text-center" style={{ lineHeight: 0.85 }}>
              {formatNumber(value)}
            </p>
            <p className="text-sm text-center">{bottom}</p>
          </div>
        ))}
      </div>
    </div>
  )
}
