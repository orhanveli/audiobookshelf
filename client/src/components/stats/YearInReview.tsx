import type { Ref } from 'react'
import { loadMyYearStats } from '@/api/stats'
import type { YearStats } from '@/api/types/config-b'
import { elapsedPrettyExtended, formatJsDate } from '@/lib/format'
import { getString, useStrings } from '@/lib/i18n'
import { createCanvas, TAN_COLOR, YEAR_IN_REVIEW_CANVAS, type CoverImage } from '@/lib/year-in-review'
import { LoadingSpinner } from '../widgets/LoadingSpinner'
import { useYearCanvas, type YearCanvasHandle } from './use-year-canvas'

async function draw(stats: YearStats, year: number, variant: number): Promise<HTMLCanvasElement> {
  const { canvas, ctx, createRoundedRect, addText, addIcon, drawCoverTiles, drawHeader, drawReadIcon } = createCanvas(YEAR_IN_REVIEW_CANVAS)
  // Legacy pushed `booksWithCovers` into `finishedBooksWithCovers` itself, so every loaded cover counts as finished.
  const bookCovers = [...stats.finishedBooksWithCovers, ...stats.booksWithCovers]
  const finishedBookCoverImgs: Record<string, CoverImage> = {}
  await drawCoverTiles(bookCovers, { cols: 5, rows: 5, tile: 215, tx: -130, ty: -120 }, (id, cover) => {
    if (bookCovers.includes(id) && !finishedBookCoverImgs[id]) finishedBookCoverImgs[id] = cover
  })

  const twoColumnWidth = 210
  drawHeader(year)

  // Top left box
  createRoundedRect(50, 100, 340, 160)
  addText(stats.numBooksFinished, '64px', 'bold', 'white', '0px', 160, 165)
  addText(getString('StatsBooksFinished'), '28px', 'normal', TAN_COLOR, '0px', 160, 210, twoColumnWidth)
  drawReadIcon(2, 100, 160)

  // Box top right
  createRoundedRect(410, 100, 340, 160)
  addText(elapsedPrettyExtended(stats.totalListeningTime, true, false), '40px', 'bold', 'white', '0px', 500, 165)
  addText(getString('StatsSpentListening'), '28px', 'normal', TAN_COLOR, '0px', 500, 205, twoColumnWidth)
  addIcon('watch_later', 'white', '52px', 440, 180)

  // Box bottom left
  createRoundedRect(50, 280, 340, 160)
  addText(stats.totalListeningSessions, '64px', 'bold', 'white', '0px', 160, 345)
  addText(getString('StatsSessions'), '28px', 'normal', TAN_COLOR, '1px', 160, 390, twoColumnWidth)
  addIcon('headphones', 'white', '52px', 95, 360)

  // Box bottom right
  createRoundedRect(410, 280, 340, 160)
  addText(stats.numBooksListened, '64px', 'bold', 'white', '0px', 500, 345)
  addText(getString('StatsBooksListenedTo'), '28px', 'normal', TAN_COLOR, '0px', 500, 390, twoColumnWidth)
  addIcon('local_library', 'white', '52px', 440, 360)

  if (!variant) {
    const topNarrator = stats.mostListenedNarrator
    if (topNarrator) {
      addText(getString('StatsTopNarrator'), '24px', 'normal', TAN_COLOR, '1px', 70, 520, 330)
      addText(topNarrator.name, '36px', 'bolder', 'white', '0px', 70, 564, 330)
      addText(elapsedPrettyExtended(topNarrator.time, true, false), '24px', 'lighter', 'white', '1px', 70, 599)
    }
    const topGenre = stats.topGenres[0]
    if (topGenre) {
      addText(getString('StatsTopGenre'), '24px', 'normal', TAN_COLOR, '1px', 430, 520, 330)
      addText(topGenre.genre, '36px', 'bolder', 'white', '0px', 430, 564, 330)
      addText(elapsedPrettyExtended(topGenre.time, true, false), '24px', 'lighter', 'white', '1px', 430, 599)
    }
    const topAuthor = stats.topAuthors[0]
    if (topAuthor) {
      addText(getString('StatsTopAuthor'), '24px', 'normal', TAN_COLOR, '1px', 70, 670, 330)
      addText(topAuthor.name, '36px', 'bolder', 'white', '0px', 70, 714, 330)
      addText(elapsedPrettyExtended(topAuthor.time, true, false), '24px', 'lighter', 'white', '1px', 70, 749)
    }
    if (stats.mostListenedMonth?.time) {
      const monthName = formatJsDate(new Date(year, stats.mostListenedMonth.month, 1), 'LLLL')
      addText(getString('StatsTopMonth'), '24px', 'normal', TAN_COLOR, '1px', 430, 670, 330)
      addText(monthName, '36px', 'bolder', 'white', '0px', 430, 714, 330)
      addText(elapsedPrettyExtended(stats.mostListenedMonth.time, true, false), '24px', 'lighter', 'white', '1px', 430, 749)
    }
  } else if (variant === 1) {
    const imgs = Object.values(finishedBookCoverImgs)
    if (imgs.length > 0) {
      ctx.textAlign = 'center'
      addText(getString('StatsBooksFinishedThisYear'), '28px', 'normal', TAN_COLOR, '0px', canvas.width / 2, 530)
      for (let i = 0; i < Math.min(5, imgs.length); i++) {
        const c = imgs[i]
        ctx.drawImage(c.img, c.sx, c.sy, c.sw, c.sw, 40 + 145 * i, 570, 140, 140)
      }
    }
  } else if (variant === 2) {
    if (stats.topAuthors.length) {
      addText(getString('StatsTopAuthors'), '24px', 'normal', TAN_COLOR, '1px', 70, 524)
      stats.topAuthors.forEach((a, i) => addText(a.name, '36px', 'bolder', 'white', '0px', 70, 584 + i * 60, 330))
    }
    if (stats.topGenres.length) {
      addText(getString('StatsTopGenres'), '24px', 'normal', TAN_COLOR, '1px', 430, 524)
      stats.topGenres.forEach((g, i) => addText(g.genre, '36px', 'bolder', 'white', '0px', 430, 584 + i * 60, 330))
    }
  }
  return canvas
}

/** Legacy `stats/YearInReview.vue`: the personal 800×800 image in three variants. */
export function YearInReview({ variant, year, processing, onProcessing, ref }: { variant: number; year: number; processing: boolean; onProcessing: (processing: boolean) => void; ref?: Ref<YearCanvasHandle> }) {
  const strings = useStrings()
  const dataUrl = useYearCanvas({ load: () => loadMyYearStats(year), draw: (s) => draw(s, year, variant), deps: [variant, year], filename: 'yearinreview.png', onProcessing, ref })
  return (
    <div>
      {processing ? (
        <div role="img" aria-label={strings.MessageLoading} className="max-w-[800px] h-80 md:h-[800px] mx-auto flex items-center justify-center">
          <LoadingSpinner />
        </div>
      ) : (
        dataUrl && <img src={dataUrl} className="mx-auto" aria-label={getString('LabelPersonalYearReview', [variant + 1])} />
      )}
    </div>
  )
}
