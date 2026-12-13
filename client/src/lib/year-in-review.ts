import { getLibraryItemCoverSrcById } from './covers'
import { getString } from './i18n'
import { toast } from './toast'

/** Legacy canvas sizes (`stats/YearInReview{,Server}.vue` 800×800, `YearInReviewShort.vue` 600×200). */
export const YEAR_IN_REVIEW_CANVAS = { width: 800, height: 800 } as const
export const YEAR_IN_REVIEW_SHORT_CANVAS = { width: 600, height: 200 } as const

export const TAN_COLOR = '#ffdb70'
export const READ_ICON_PATH = 'M19 1H5c-1.1 0-1.99.9-1.99 2L3 15.93c0 .69.35 1.3.88 1.66L12 23l8.11-5.41c.53-.36.88-.97.88-1.66L21 3c0-1.1-.9-2-2-2zm-9 15l-5-5 1.41-1.41L10 13.17l7.59-7.59L19 7l-9 9z'

export interface CoverImage {
  img: HTMLImageElement
  sx: number
  sy: number
  sw: number
}

/** The drawing helpers the three legacy components each defined inline. */
export function createCanvas(size: { width: number; height: number }) {
  const canvas = document.createElement('canvas')
  canvas.width = size.width
  canvas.height = size.height
  const ctx = canvas.getContext('2d') as CanvasRenderingContext2D

  const createRoundedRect = (x: number, y: number, w: number, h: number) => {
    const grd1 = ctx.createLinearGradient(x, y, x + w, y + h)
    grd1.addColorStop(0, '#44444455')
    grd1.addColorStop(1, '#ffffff11')
    ctx.fillStyle = grd1
    ctx.strokeStyle = '#C0C0C088'
    ctx.beginPath()
    ctx.roundRect(x, y, w, h, [20])
    ctx.fill()
    ctx.stroke()
  }

  const addText = (value: string | number, fontSize: string, fontWeight: string, color: string, letterSpacing: string, x: number, y: number, maxWidth = 0) => {
    let text = String(value)
    ctx.fillStyle = color
    ctx.font = `${fontWeight} ${fontSize} Source Sans Pro`
    ctx.letterSpacing = letterSpacing
    // If maxWidth is specified then continue to remove chars until under maxWidth and add ellipsis
    if (maxWidth) {
      let txtWidth = ctx.measureText(text).width
      while (txtWidth > maxWidth) {
        console.warn(`Text "${text}" is greater than max width ${maxWidth} (width:${txtWidth})`)
        if (text.endsWith('...'))
          text = text.slice(0, -4) // Repeated checks remove 1 char at a time
        else text = text.slice(0, -3) // First check remove last 3 chars
        text += '...'
        txtWidth = ctx.measureText(text).width
      }
    }
    ctx.fillText(text, x, y)
  }

  const addIcon = (icon: string, color: string, fontSize: string, x: number, y: number) => {
    ctx.fillStyle = color
    ctx.font = `${fontSize} Material Symbols Rounded`
    ctx.fillText(icon, x, y)
  }

  /** Background and the rotated, faded grid of cover tiles; `onCover` gets each loaded cover. */
  const drawCoverTiles = async (ids: string[], grid: { cols: number; rows: number; tile: number; tx: number; ty: number }, onCover: (id: string, cover: CoverImage) => void) => {
    ctx.fillStyle = '#232323'
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    if (!ids.length) return
    let index = 0
    ctx.globalAlpha = 0.25
    ctx.save()
    ctx.translate(canvas.width / 2, canvas.height / 2)
    ctx.rotate((-Math.PI / 180) * 25)
    ctx.translate(-canvas.width / 2, -canvas.height / 2)
    ctx.translate(grid.tx, grid.ty)
    for (let x = 0; x < grid.cols; x++) {
      for (let y = 0; y < grid.rows; y++) {
        const libraryItemId = ids[index % ids.length]
        index++
        await new Promise<void>((resolve) => {
          const img = new Image()
          img.crossOrigin = 'anonymous'
          img.addEventListener('load', () => {
            const sw = img.width > img.height ? img.height : img.width
            const sx = -(sw - img.width) / 2
            const sy = -(sw - img.height) / 2
            ctx.drawImage(img, sx, sy, sw, sw, grid.tile * x, grid.tile * y, grid.tile, grid.tile)
            onCover(libraryItemId, { img, sx, sy, sw })
            resolve()
          })
          img.addEventListener('error', () => resolve())
          img.src = getLibraryItemCoverSrcById(libraryItemId)
        })
      }
    }
    ctx.restore()
  }

  /** The gradient overlay, the abs icon and the "audiobookshelf / <year> Year in Review" header. */
  const drawHeader = (year: number) => {
    ctx.globalAlpha = 1
    ctx.textBaseline = 'middle'
    const grd1 = ctx.createLinearGradient(0, 0, canvas.width, canvas.height)
    grd1.addColorStop(0, '#000000aa')
    grd1.addColorStop(1, '#cd9d49aa')
    ctx.fillStyle = grd1
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    ctx.fillStyle = TAN_COLOR
    ctx.font = '42px absicons'
    ctx.fillText('', 15, 36)
    addText('audiobookshelf', '28px', 'normal', TAN_COLOR, '0px', 65, 28)
    addText(`${year} ${getString('StatsYearInReview')}`, '18px', 'bold', 'white', '1px', 65, 51)
  }

  /** The read (bookmark-check) icon at the given scale and offset. */
  const drawReadIcon = (scale: number, e: number, f: number) => {
    const readIconPath = new Path2D()
    readIconPath.addPath(new Path2D(READ_ICON_PATH), { a: scale, d: scale, e, f })
    ctx.fillStyle = '#ffffff'
    ctx.fill(readIconPath)
  }

  return { canvas, ctx, createRoundedRect, addText, addIcon, drawCoverTiles, drawHeader, drawReadIcon }
}

/** Legacy `share()`: the canvas as a PNG file through the Web Share API. */
export function shareCanvas(canvas: HTMLCanvasElement | null, filename: string): void {
  canvas?.toBlob((blob) => {
    if (!blob) return
    const shareData = { files: [new File([blob], filename, { type: blob.type })] }
    if (navigator.canShare(shareData)) {
      navigator
        .share(shareData)
        .then(() => console.log('Share success'))
        .catch((error: Error) => {
          console.error('Failed to share', error)
          if (error.name !== 'AbortError') toast.error(getString('ToastFailedToShare') + ': ' + error.message)
        })
    } else {
      toast.error(getString('ToastErrorCannotShare'))
    }
  })
}
