import { useImperativeHandle, useMemo, useRef, useState } from 'react'
import { Document, Page, pdfjs } from 'react-pdf'
import 'react-pdf/dist/Page/AnnotationLayer.css'
import { routerBasePath } from '@/config'
import { api, apiUrl, refreshAccessToken } from '@/lib/http'
import { getMediaProgress } from '@/lib/permissions'
import { useWindowSize } from '@/lib/use-window-size'
import { useSession } from '@/stores/session'
import { IconBtn } from '../ui/IconBtn'
import { ebookPath, type ReaderProps } from './Reader'

// pdfjs-dist is react-pdf's own dependency, which Bun's isolated install does not expose to this package, so its worker
// is a byte-identical copy in public/pdfjs/ (like libarchive's worker). Set here: react-pdf's README requires the module that renders.
pdfjs.GlobalWorkerOptions.workerSrc = `${routerBasePath}/pdfjs/pdf.worker.min.mjs`

/** Legacy `savedPage`: the saved page number when progress is kept, else 0. */
function savedPageOf(libraryItemId: string, keepProgress: boolean): number {
  if (!keepProgress) return 0
  const location = getMediaProgress(useSession.getState().user, libraryItemId)?.ebookLocation
  if (!location || isNaN(Number(location))) return 0
  return Number(location)
}

/** Legacy `readers/PdfReader.vue` on react-pdf: the file with the Authorization header, one refresh and a rebuilt source on 401. */
export function PdfReader({ libraryItem, playerOpen, keepProgress, fileId, ref }: ReaderProps) {
  const libraryItemId = libraryItem.id
  const { width: windowWidth, height: windowHeight } = useWindowSize()
  const [scale, setScale] = useState(1)
  const [loadedRatio, setLoadedRatio] = useState(0)
  const [page, setPage] = useState(1)
  const [numPages, setNumPages] = useState(0)
  const [token, setToken] = useState(() => useSession.getState().accessToken)
  const isRefreshing = useRef(false)

  const pdfHeight = windowHeight < 400 || !playerOpen ? windowHeight - 120 : windowHeight - 284
  const fitToPageWidth = pdfHeight * 0.6
  const pdfWidth = fitToPageWidth * scale
  // Legacy's box is a flex item that shrinks to the window, and vue-pdf's canvas filled it inside the 1 px border.
  const pageWidth = Math.min(pdfWidth, windowWidth) - 2
  const maxScale = Math.floor((windowWidth * 10) / fitToPageWidth) / 10
  const canGoNext = page < numPages
  const canGoPrev = page > 1

  // A new object per token, so react-pdf loads the document again after a refresh (legacy `pdfDocInitParams`).
  const file = useMemo(() => ({ url: apiUrl(ebookPath(libraryItemId, fileId)) }), [libraryItemId, fileId])
  const options = useMemo(() => ({ httpHeaders: { Authorization: `Bearer ${token}` } }), [token])

  const updateProgress = (nextPage: number) => {
    if (!keepProgress) return
    if (!numPages) {
      console.error('Num pages not loaded')
      return
    }
    const payload = { ebookLocation: nextPage, ebookProgress: Math.max(0, Math.min(1, (nextPage - 1) / numPages)) }
    api.patch(`/api/me/progress/${libraryItemId}`, payload).catch((error: unknown) => {
      console.error('EpubReader.updateProgress failed:', error)
    })
  }

  const prev = () => {
    if (page <= 1) return
    setPage(page - 1)
    updateProgress(page - 1)
  }
  const next = () => {
    if (page >= numPages) return
    setPage(page + 1)
    updateProgress(page + 1)
  }

  useImperativeHandle(ref, () => ({ next, prev }))

  const refreshToken = async () => {
    if (isRefreshing.current) return
    isRefreshing.current = true
    // A failed refresh clears the session and goes to /login (http.ts), like legacy's `$router.push('/login')`.
    const newAccessToken = await refreshAccessToken().catch((error: unknown) => {
      console.error('Failed to refresh token', error)
      return null
    })
    if (!newAccessToken) return
    setToken(newAccessToken)
    isRefreshing.current = false
  }

  const onError = (err: Error & { status?: number }) => {
    if (err?.status === 401) {
      console.log('Received 401 error, refreshing token')
      void refreshToken()
      return
    }
    console.error(err)
  }

  return (
    <div className="w-full h-full pt-20 relative">
      <div style={{ display: canGoPrev ? undefined : 'none' }} className="absolute top-0 left-0 h-full w-1/2 hover:opacity-100 opacity-0 z-10 cursor-pointer" onClick={stop(prev)} onMouseDown={(e) => e.preventDefault()}>
        <div className="flex items-center justify-center h-full w-1/2">
          <span className="material-symbols text-5xl text-white/30 cursor-pointer hover:text-white/90">arrow_back_ios</span>
        </div>
      </div>
      <div style={{ display: canGoNext ? undefined : 'none' }} className="absolute top-0 right-0 h-full w-1/2 hover:opacity-100 opacity-0 z-10 cursor-pointer" onClick={stop(next)} onMouseDown={(e) => e.preventDefault()}>
        <div className="flex items-center justify-center h-full w-1/2 ml-auto">
          <span className="material-symbols text-5xl text-white/30 cursor-pointer hover:text-white/90">arrow_forward_ios</span>
        </div>
      </div>

      <div className="absolute top-0 right-20 bg-bg text-gray-100 border-b border-l border-r border-gray-400 z-20 rounded-b-md px-2 h-9 hidden md:flex items-center text-center">
        <p className="font-mono">
          {page} / {numPages}
        </p>
      </div>
      <div className="absolute top-0 right-40 bg-bg text-gray-100 border-b border-l border-r border-gray-400 z-20 rounded-b-md px-2 h-9 hidden md:flex items-center text-center">
        <IconBtn icon="zoom_out" size={8} disabled={!(scale > 1)} borderless className="mr-px" ariaLabel="Zoom out" onClick={() => setScale((s) => s - 0.1)} />
        <IconBtn icon="zoom_in" size={8} disabled={!(scale < maxScale)} borderless className="ml-px" ariaLabel="Zoom in" onClick={() => setScale((s) => s + 0.1)} />
      </div>

      <div style={{ height: pdfHeight + 'px' }} className="overflow-hidden m-auto">
        <div className="flex items-center justify-center">
          <div style={{ width: pdfWidth + 'px', height: pdfHeight + 'px' }} className="overflow-auto">
            {loadedRatio > 0 && loadedRatio < 1 && <div style={{ backgroundColor: 'green', color: 'white', textAlign: 'center', width: loadedRatio * 100 + '%' }}>{Math.floor(loadedRatio * 100)}%</div>}
            <Document
              key={token ?? ''}
              file={file}
              options={options}
              className="m-auto z-10 border border-black/20 shadow-md"
              loading={null}
              onLoadProgress={({ loaded, total }) => setLoadedRatio(total ? loaded / total : 0)}
              onLoadError={onError}
              onSourceError={onError}
              onItemClick={({ pageNumber }) => setPage(pageNumber)}
              onLoadSuccess={(pdf) => {
                setNumPages(pdf.numPages)
                const savedPage = savedPageOf(libraryItemId, keepProgress)
                if (savedPage > 0 && savedPage <= pdf.numPages) setPage(savedPage)
              }}
            >
              <Page pageNumber={page} width={pageWidth} renderTextLayer={false} loading={null} />
            </Document>
          </div>
        </div>
      </div>
    </div>
  )
}

const stop = (fn: () => void) => (e: { stopPropagation: () => void; preventDefault: () => void }) => {
  e.stopPropagation()
  e.preventDefault()
  fn()
}
