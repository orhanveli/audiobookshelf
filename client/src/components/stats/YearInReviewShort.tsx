import type { Ref } from 'react'
import { loadMyYearStats } from '@/api/stats'
import type { YearStats } from '@/api/types/config-b'
import { getString } from '@/lib/i18n'
import { createCanvas, TAN_COLOR, YEAR_IN_REVIEW_SHORT_CANVAS } from '@/lib/year-in-review'
import { LoadingSpinner } from '../widgets/LoadingSpinner'
import { useYearCanvas, type YearCanvasHandle } from './use-year-canvas'

async function draw(stats: YearStats, year: number): Promise<HTMLCanvasElement> {
  const { canvas, createRoundedRect, addText, addIcon, drawCoverTiles, drawHeader, drawReadIcon } = createCanvas(YEAR_IN_REVIEW_SHORT_CANVAS)
  await drawCoverTiles([...stats.finishedBooksWithCovers, ...stats.booksWithCovers], { cols: 4, rows: 3, tile: 155, tx: -10, ty: -90 }, () => {})

  const twoColumnWidth = 180
  drawHeader(year)

  createRoundedRect(15, 75, 280, 110)
  addText(stats.numBooksFinished, '48px', 'bold', 'white', '0px', 105, 120)
  addText(getString('StatsBooksFinished'), '20px', 'normal', TAN_COLOR, '0px', 105, 155, twoColumnWidth)
  drawReadIcon(1.5, 55, 115)

  createRoundedRect(305, 75, 280, 110)
  addText(stats.numBooksListened, '48px', 'bold', 'white', '0px', 400, 120)
  addText(getString('StatsBooksListenedTo'), '20px', 'normal', TAN_COLOR, '0px', 400, 155, twoColumnWidth)
  addIcon('local_library', 'white', '42px', 345, 130)
  return canvas
}

/** Legacy `stats/YearInReviewShort.vue`: the 600×200 personal summary image. */
export function YearInReviewShort({ year, processing, onProcessing, ref }: { year: number; processing: boolean; onProcessing: (processing: boolean) => void; ref?: Ref<YearCanvasHandle> }) {
  const dataUrl = useYearCanvas({ load: () => loadMyYearStats(year), draw: (s) => draw(s, year), deps: [year], filename: 'yearinreviewshort.png', onProcessing, ref })
  return (
    <div>
      {processing ? (
        <div className="max-w-[600px] h-32 sm:h-[200px] flex items-center justify-center">
          <LoadingSpinner />
        </div>
      ) : (
        dataUrl && <img src={dataUrl} />
      )}
    </div>
  )
}
