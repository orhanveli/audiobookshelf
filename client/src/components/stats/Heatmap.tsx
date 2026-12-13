import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type MouseEvent } from 'react'
import { addDaysToDate, addDaysToToday, elapsedPrettyLocalized, formatJsDate } from '@/lib/format'
import { getString, useStrings } from '@/lib/i18n'

const outlineColors = ['rgba(27, 31, 35, 0.06)', 'rgba(255,255,255,0.03)']
const bgColors = ['rgb(45,45,45)', 'rgb(14, 68, 41)', 'rgb(0, 109, 50)', 'rgb(38, 166, 65)', 'rgb(57, 211, 83)']
const blockWidth = 13
const innerHeight = 13 * 7
const labelStyle = (x: number, y: number): CSSProperties => ({ transform: `translate(${x}px, ${y}px)`, lineHeight: '10px', fontSize: '10px' })
const blockStyle = (bg: string, outline: string, translate?: string): CSSProperties => ({ ...(translate ? { transform: translate } : {}), backgroundColor: bg, outline: `1px solid ${outline}`, outlineOffset: '-1px' })

interface Block {
  dateString: string
  datePretty: string
  value: number
  style: CSSProperties
}

/** Legacy `buildData`: the visible day blocks, month labels and the count of days listened in the last year. */
function buildData(daysListening: Record<string, number>, daysToShow: number) {
  const dayOfWeekToday = new Date().getDay()
  const numDaysInTheLastYear = 52 * 7 + dayOfWeekToday
  const firstDay = addDaysToToday(-numDaysInTheLastYear) as Date
  let daysListenedInTheLastYear = 0
  let maxValue = 0
  let minValue = 0
  const dates = []
  for (let i = 0; i < numDaysInTheLastYear + 1; i++) {
    const date = i === 0 ? firstDay : (addDaysToDate(firstDay, i) as Date)
    const dateString = formatJsDate(date, 'yyyy-MM-dd')
    if (daysListening[dateString] > 0) daysListenedInTheLastYear++
    const visibleDayIndex = i - (numDaysInTheLastYear - daysToShow)
    if (visibleDayIndex < 0) continue
    const dateObj = { col: Math.floor(visibleDayIndex / 7), row: visibleDayIndex % 7, dateString, datePretty: formatJsDate(date, 'MMM d, yyyy'), monthString: formatJsDate(date, 'MMM'), dayOfMonth: Number(dateString.split('-').pop()), value: daysListening[dateString] || 0 }
    dates.push(dateObj)
    if (dateObj.value > 0) {
      if (dateObj.value > maxValue) maxValue = dateObj.value
      if (!minValue || dateObj.value < minValue) minValue = dateObj.value
    }
  }
  const range = maxValue - minValue + 0.01
  const data: (Block & { col: number; monthString: string; dayOfMonth: number })[] = dates.map((d) => {
    let bgColor = bgColors[0]
    let outlineColor = outlineColors[0]
    if (d.value) {
      outlineColor = outlineColors[1]
      bgColor = bgColors[Math.floor(((d.value - minValue) / range) * 4) + 1] || 'red'
    }
    return { ...d, style: blockStyle(bgColor, outlineColor, `translate(${d.col * 13}px,${d.row * 13}px)`) }
  })
  const monthLabels: { id: string; label: string; style: CSSProperties }[] = []
  let lastMonth: string | null = null
  for (const d of data) {
    if (d.monthString !== lastMonth && Math.floor(d.dayOfMonth / 7) <= 2) {
      monthLabels.push({ id: d.dateString + '-ml', label: d.monthString, style: labelStyle(d.col * 13, -15) })
      lastMonth = d.monthString
    }
  }
  return { data, monthLabels, daysListenedInTheLastYear }
}

/** Legacy `stats/Heatmap.vue`: a year of listening days, sized to the width it has when mounted. */
export function Heatmap({ daysListening, className }: { daysListening: Record<string, number>; className?: string }) {
  const strings = useStrings()
  const root = useRef<HTMLDivElement>(null)
  const [maxInnerWidth, setMaxInnerWidth] = useState<number | null>(null)
  const tooltip = useRef<{ el: HTMLDivElement; text: HTMLParagraphElement; arrow: HTMLDivElement } | null>(null)
  const showingIndex = useRef(-1)

  // Legacy `mounted`: measured once.
  useLayoutEffect(() => setMaxInnerWidth((root.current?.clientWidth ?? 0) - 52), [])
  // Legacy never removed the tooltip element; it is removed with the heatmap here.
  useEffect(() => () => tooltip.current?.el.remove(), [])

  const weeksToShow = Math.min(52, Math.floor((maxInnerWidth ?? 0) / blockWidth) - 1)
  const innerWidth = (weeksToShow + 1) * 13
  const daysToShow = weeksToShow * 7 + new Date().getDay()
  const { data, monthLabels, daysListenedInTheLastYear } = maxInnerWidth === null ? { data: [], monthLabels: [], daysListenedInTheLastYear: 0 } : buildData(daysListening ?? {}, daysToShow)
  const dayLabels = [2, 4, 6].map((d, i) => ({ label: formatJsDate(new Date(2023, 0, d), 'EEE'), style: labelStyle(-25, 13 * (i * 2 + 1)) }))

  const hideTooltip = () => {
    if (showingIndex.current >= 0 && tooltip.current) {
      tooltip.current.el.style.display = 'none'
      showingIndex.current = -1
    }
  }

  const showTooltip = (index: number, block: Block, rect: DOMRect) => {
    if (tooltip.current && showingIndex.current === index) return
    if (!tooltip.current) {
      const el = document.createElement('div')
      el.className = 'absolute top-0 left-0 rounded-sm bg-gray-500 text-white p-2 text-white max-w-xs pointer-events-none'
      el.style.display = 'none'
      el.id = 'heatmap-tooltip'
      const text = document.createElement('p')
      text.innerText = 'Tooltip'
      text.style.fontSize = '10px'
      text.style.lineHeight = '10px'
      el.appendChild(text)
      const arrow = document.createElement('div')
      arrow.className = 'text-gray-500 arrow-down-small absolute -bottom-1 left-0 right-0 mx-auto'
      el.appendChild(arrow)
      document.body.appendChild(el)
      tooltip.current = { el, text, arrow }
    }
    const t = tooltip.current
    showingIndex.current = index
    t.el.style.display = 'block'
    // i18n string HTML (legacy innerHTML) filled with a duration and a formatted date; no user data.
    t.text.innerHTML = block.value ? getString('MessageHeatmapListeningTimeTooltip', [elapsedPrettyLocalized(block.value, true), block.datePretty]) : getString('MessageHeatmapNoListeningSessions', [block.datePretty])
    const w = t.el.getBoundingClientRect().width / 2
    let left = rect.x - w
    let offsetX = 0
    if (left < 0) {
      offsetX = Math.abs(left)
      left = 0
    } else if (rect.x + w > window.innerWidth - 10) {
      offsetX = window.innerWidth - 10 - (rect.x + w)
      left += offsetX
    }
    t.el.style.transform = `translate(${left}px, ${rect.y - 32}px)`
    t.arrow.style.transform = `translate(${5 - offsetX}px, 0px)`
  }

  const mouseover = (e: MouseEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement
    const index = Number(target.dataset.index)
    if (target.dataset.index === undefined || isNaN(index)) return hideTooltip()
    showTooltip(index, data[index], target.getBoundingClientRect())
  }

  return (
    <div ref={root} id="heatmap" className={`w-full ${className ?? ''}`}>
      <div className="mx-auto" style={{ height: innerHeight + 160 + 'px', width: innerWidth + 52 + 'px', backgroundColor: 'rgba(13, 17, 23, 0)' }}>
        <p className="mb-2 px-1 text-sm text-gray-200">{getString('MessageDaysListenedInTheLastYear', [daysListenedInTheLastYear])}</p>
        <div className="border border-white/25 rounded-sm py-2 w-full" style={{ backgroundColor: '#232323', height: innerHeight + 80 + 'px' }}>
          <div style={{ width: innerWidth + 'px', height: innerHeight + 'px' }} className="ml-10 mt-5 absolute" onMouseOver={mouseover} onMouseOut={hideTooltip}>
            {dayLabels.map((d) => (
              <div key={d.label} style={d.style} className="absolute top-0 left-0 text-gray-300">
                {d.label}
              </div>
            ))}
            {monthLabels.map((m) => (
              <div key={m.id} style={m.style} className="absolute top-0 left-0 text-gray-300">
                {m.label}
              </div>
            ))}
            {data.map((block, index) => (
              <div key={block.dateString} style={block.style} data-index={index} className="absolute top-0 left-0 h-2.5 w-2.5 rounded-xs" />
            ))}
            <div className="flex py-2 px-4" style={{ marginTop: innerHeight + 'px' }}>
              <div className="grow" />
              <p style={{ fontSize: '10px', lineHeight: '10px' }} className="text-gray-400 px-1">
                {strings.LabelLess}
              </p>
              {bgColors.map((bg, i) => (
                <div key={`legend-${i}`} style={{ ...blockStyle(bg, outlineColors[i ? 1 : 0]), marginLeft: '1.5px', marginRight: '1.5px' }} className="h-2.5 w-2.5 rounded-xs" />
              ))}
              <p style={{ fontSize: '10px', lineHeight: '10px' }} className="text-gray-400 px-1">
                {strings.LabelMore}
              </p>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
