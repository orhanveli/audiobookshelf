import type { Ref } from 'react'
import { loadServerYearStats } from '@/api/stats'
import type { ServerYearStats } from '@/api/types/config-b'
import { bytesPretty, elapsedPrettyExtended } from '@/lib/format'
import { getString, useStrings } from '@/lib/i18n'
import { createCanvas, TAN_COLOR, YEAR_IN_REVIEW_CANVAS, type CoverImage } from '@/lib/year-in-review'
import { LoadingSpinner } from '../widgets/LoadingSpinner'
import { useYearCanvas, type YearCanvasHandle } from './use-year-canvas'

async function draw(stats: ServerYearStats, year: number, variant: number): Promise<HTMLCanvasElement> {
  const { canvas, ctx, createRoundedRect, addText, drawCoverTiles, drawHeader } = createCanvas(YEAR_IN_REVIEW_CANVAS)
  const imgsToAdd: Record<string, CoverImage> = {}
  await drawCoverTiles(stats.booksAddedWithCovers, { cols: 5, rows: 5, tile: 215, tx: -130, ty: -120 }, (id, cover) => {
    if (!imgsToAdd[id]) imgsToAdd[id] = cover
  })

  const threeColumnTextWidth = 200
  drawHeader(year)

  createRoundedRect(40, 100, 230, 100)
  ctx.textAlign = 'center'
  addText(stats.numBooksAdded, '48px', 'bold', 'white', '0px', 155, 140)
  addText(getString('StatsBooksAdded'), '18px', 'normal', TAN_COLOR, '0px', 155, 170, threeColumnTextWidth)

  createRoundedRect(285, 100, 230, 100)
  addText(stats.numAuthorsAdded, '48px', 'bold', 'white', '0px', 400, 140)
  addText(getString('StatsAuthorsAdded'), '18px', 'normal', TAN_COLOR, '0px', 400, 170, threeColumnTextWidth)

  createRoundedRect(530, 100, 230, 100)
  addText(stats.numListeningSessions, '48px', 'bold', 'white', '0px', 645, 140)
  addText(getString('StatsSessions'), '18px', 'normal', TAN_COLOR, '1px', 645, 170, threeColumnTextWidth)

  if (stats.totalBooksAddedSize) {
    addText(getString('StatsCollectionGrewTo'), '24px', 'normal', TAN_COLOR, '0px', canvas.width / 2, 260)
    addText(bytesPretty(stats.totalBooksSize), '36px', 'bolder', 'white', '0px', canvas.width / 2, 300)
    addText('+' + bytesPretty(stats.totalBooksAddedSize), '20px', 'lighter', 'white', '0px', canvas.width / 2, 330)
  }
  if (stats.totalBooksAddedDuration) {
    addText(getString('StatsTotalDuration'), '24px', 'normal', TAN_COLOR, '0px', canvas.width / 2, 400)
    addText(elapsedPrettyExtended(stats.totalBooksDuration, true, false), '36px', 'bolder', 'white', '0px', canvas.width / 2, 440)
    addText('+' + elapsedPrettyExtended(stats.totalBooksAddedDuration, true, false), '20px', 'lighter', 'white', '0px', canvas.width / 2, 470)
  }

  if (!variant) {
    const imgs = Object.values(imgsToAdd)
    if (imgs.length > 0) {
      addText(getString('StatsBooksAdditional'), '24px', 'normal', TAN_COLOR, '0px', canvas.width / 2, 540)
      for (let i = 0; i < Math.min(5, imgs.length); i++) {
        const c = imgs[i]
        ctx.drawImage(c.img, c.sx, c.sy, c.sw, c.sw, 40 + 145 * i, 580, 140, 140)
      }
    }
  } else {
    // Variant 1 lists narrators, variant 2 genres; both list authors on the left.
    ctx.textAlign = 'left'
    if (stats.topAuthors.length) {
      addText(getString('StatsTopAuthors'), '24px', 'normal', TAN_COLOR, '1px', 70, 549, 330)
      stats.topAuthors.forEach((a, i) => addText(a.name, '36px', 'bolder', 'white', '0px', 70, 609 + i * 60, 330))
    }
    if (variant === 1 && stats.topNarrators.length) {
      addText(getString('StatsTopNarrators'), '24px', 'normal', TAN_COLOR, '1px', 430, 549)
      stats.topNarrators.forEach((n, i) => addText(n.name, '36px', 'bolder', 'white', '0px', 430, 609 + i * 60, 330))
    }
    if (variant === 2 && stats.topGenres.length) {
      addText(getString('StatsTopGenres'), '24px', 'normal', TAN_COLOR, '1px', 430, 549)
      stats.topGenres.forEach((g, i) => addText(g.genre, '36px', 'bolder', 'white', '0px', 430, 609 + i * 60, 330))
    }
  }
  return canvas
}

/** Legacy `stats/YearInReviewServer.vue`: the admin 800×800 server image in three variants. */
export function YearInReviewServer({ variant, year, processing, onProcessing, ref }: { variant: number; year: number; processing: boolean; onProcessing: (processing: boolean) => void; ref?: Ref<YearCanvasHandle> }) {
  const strings = useStrings()
  const dataUrl = useYearCanvas({ load: () => loadServerYearStats(year), draw: (s) => draw(s, year, variant), deps: [variant, year], filename: 'yearinreviewserver.png', onProcessing, ref })
  return (
    <div>
      {processing ? (
        <div role="img" aria-label={strings.MessageLoading} className="max-w-[800px] h-80 md:h-[800px] mx-auto flex items-center justify-center">
          <LoadingSpinner />
        </div>
      ) : (
        dataUrl && <img src={dataUrl} className="mx-auto" aria-label={getString('LabelServerYearReview', [variant + 1])} />
      )}
    </div>
  )
}
