import { Archive, type FilesObject } from 'libarchive.js/main.js'
import { CompressedFile } from 'libarchive.js/src/compressed-file.js'
import { useEffect, useImperativeHandle, useRef, useState } from 'react'
import { routerBasePath } from '@/config'
import { api, apiFetch } from '@/lib/http'
import { getMediaProgress } from '@/lib/permissions'
import { toast } from '@/lib/toast'
import { useClickOutside } from '@/lib/use-click-outside'
import { xmlToJson, type XmlJson } from '@/lib/xml'
import { useSession } from '@/stores/session'
import { IconBtn } from '../ui/IconBtn'
import { LoadingIndicator } from '../ui/LoadingIndicator'
import { ebookPath, type ReaderProps } from './Reader'
import { extname } from '@/lib/path'

// This is % with respect to the screen width
const MAX_SCALE = 400
const MIN_SCALE = 10

// Legacy used the unprefixed `/libarchive/worker-bundle.js` (the server rewrote it); here under the base path.
Archive.init({ workerUrl: routerBasePath + '/libarchive/worker-bundle.js' })

/** Vue's `{{ }}`: a nested value (single-line XML) shows as indented JSON, not `[object Object]`. */
const metadataText = (v: XmlJson[string] | undefined) => (typeof v === 'object' && v ? JSON.stringify(v, null, 2) : (v ?? ''))

// One fixed locale: the saved page number must mean the same page in every browser.
const naturalOrder = new Intl.Collator('en', { numeric: true })

const compareText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)

/** Image files in natural order of their path, one folder after the other (legacy: by the last number of the file name only; upstream #5011). */
export function orderComicPages(filenames: string[]): string[] {
  const acceptableImages = ['.jpeg', '.jpg', '.png', '.webp']
  return (
    filenames
      .filter((f) => acceptableImages.includes(extname(f).toLowerCase()))
      // Without the extension, whose dot would sort "p1.jpg" after "p1.5.jpg"
      .map((filename) => ({ filename, parts: filename.slice(0, -extname(filename).length).split('/') }))
      .sort((a, b) => {
        // Part by part, so that the folder "1" comes before "1.5"
        for (let i = 0; i < Math.max(a.parts.length, b.parts.length); i++) {
          const [x, y] = [a.parts[i] ?? '', b.parts[i] ?? '']
          // The collator calls "1" and "01" equal: compare their text, or the pages of the two folders would mix
          const order = naturalOrder.compare(x, y) || compareText(x, y)
          if (order) return order
        }
        return compareText(a.filename, b.filename)
      })
      .map((page) => page.filename)
  )
}

/** Legacy `flattenFilesObject`: images in subfolders keyed by their path (https://github.com/advplyr/audiobookshelf/issues/811). */
function flattenFilesObject(obj: FilesObject, prefix = ''): Record<string, CompressedFile> {
  let out: Record<string, CompressedFile> = {}
  for (const key in obj) {
    const newKey = prefix ? prefix + '/' + key : key
    const value = obj[key]
    if (value instanceof CompressedFile) out[newKey] = value
    else if (!key.startsWith('_') && typeof value === 'object' && !Array.isArray(value)) out = { ...out, ...flattenFilesObject(value, newKey) }
    else out[newKey] = value as unknown as CompressedFile
  }
  return out
}

function readFile(file: Blob, as: 'dataUrl' | 'text'): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result as string)
    reader.onerror = () => reject(reader.error)
    if (as === 'dataUrl') reader.readAsDataURL(file)
    else reader.readAsText(file)
  })
}

const cleanPageName = (p: string) => (p.length > 50 ? `${p.slice(0, 22)} ... ${p.slice(p.length - 23)}` : p)

/** Legacy `readers/ComicReader.vue`: cbz/cbr through libarchive.js. */
export function ComicReader({ libraryItem, keepProgress, fileId, ref }: ReaderProps) {
  const libraryItemId = libraryItem.id
  const [loading, setLoading] = useState(false)
  const [pages, setPages] = useState<string[] | null>(null)
  const filesRef = useRef<Record<string, CompressedFile>>({})
  const [mainImg, setMainImg] = useState<string | null>(null)
  const [page, setPageState] = useState(0)
  const [pageMenuWidth, setPageMenuWidth] = useState(256)
  const [showPageMenu, setShowPageMenu] = useState(false)
  const [showInfoMenu, setShowInfoMenu] = useState(false)
  const [loadedFirstPage, setLoadedFirstPage] = useState(false)
  const [comicMetadata, setComicMetadata] = useState<XmlJson | null>(null)
  const [scale, setScale] = useState(80)
  const pageMenuRef = useRef<HTMLDivElement>(null)
  const infoMenuRef = useRef<HTMLDivElement>(null)
  const imageContainerRef = useRef<HTMLDivElement>(null)
  const prevButtonRef = useRef<HTMLDivElement>(null)
  const nextButtonRef = useRef<HTMLDivElement>(null)

  const numPages = pages?.length ?? 0
  const canGoNext = page < numPages
  const canGoPrev = page > 1
  const cleanedPageNames = pages?.map(cleanPageName) ?? []

  const savedPage = () => {
    if (!keepProgress) return 0
    const location = getMediaProgress(useSession.getState().user, libraryItemId)?.ebookLocation
    if (!location || isNaN(Number(location))) return 0
    return Number(location)
  }

  const updateProgress = (nextPage: number, total: number) => {
    if (!keepProgress) return
    if (!total) {
      console.error('Num pages not loaded')
      return
    }
    if (savedPage() === nextPage) return
    const payload = { ebookLocation: nextPage, ebookProgress: Math.max(0, Math.min(1, (nextPage - 1) / total)) }
    api.patch(`/api/me/progress/${libraryItemId}`, payload).catch((error: unknown) => {
      console.error('ComicReader.updateProgress failed:', error)
    })
  }

  const extractFile = async (filename: string) => {
    const loadTimeout = setTimeout(() => setLoading(true), 150)
    try {
      const file = await filesRef.current[filename].extract()
      clearTimeout(loadTimeout)
      setMainImg(await readFile(file, 'dataUrl'))
    } catch (e) {
      clearTimeout(loadTimeout)
      console.error(e)
      toast.error('Read page file failed')
    }
    setLoading(false)
  }

  const setPage = (nextPage: number, allPages = pages ?? []) => {
    if (nextPage <= 0 || nextPage > allPages.length) return
    setShowPageMenu(false)
    setShowInfoMenu(false)
    setPageState(nextPage)
    updateProgress(nextPage, allPages.length)
    return extractFile(allPages[nextPage - 1])
  }

  const next = () => {
    if (!canGoNext) return
    void setPage(page + 1)
  }
  const prev = () => {
    if (!canGoPrev) return
    void setPage(page - 1)
  }

  useImperativeHandle(ref, () => ({ next, prev }))

  const clickOutside = () => {
    setShowPageMenu(false)
    setShowInfoMenu(false)
  }
  useClickOutside(pageMenuRef, clickOutside, 'click')
  useClickOutside(infoMenuRef, clickOutside, 'click')

  useEffect(() => {
    let cancelled = false
    const extract = async () => {
      setLoading(true)
      const buff = await apiFetch<Blob>(ebookPath(libraryItemId, fileId), { responseType: 'blob' })
      const archive = await Archive.open(buff)
      const filesObject = flattenFilesObject(await archive.getFilesObject())
      if (cancelled) return
      filesRef.current = filesObject
      const filenames = Object.keys(filesObject)
      const ordered = orderComicPages(filenames)
      setPages(ordered)

      const xmlFile = filenames.find((f) => extname(f).toLowerCase() === '.xml')
      if (xmlFile) {
        try {
          const xml = await readFile(await filesObject[xmlFile].extract(), 'text')
          if (!cancelled) setComicMetadata(xmlToJson(xml))
        } catch (error) {
          console.error(error)
        }
      }

      // Calculate page menu size
      const largestFilename = ordered
        .map(cleanPageName)
        .sort((a, b) => a.length - b.length)
        .pop()
      const pEl = document.createElement('p')
      pEl.innerText = largestFilename ?? ''
      pEl.style.fontSize = '0.875rem'
      pEl.style.opacity = '0'
      pEl.style.position = 'absolute'
      document.body.appendChild(pEl)
      const textWidth = pEl.getBoundingClientRect()?.width
      if (textWidth) setPageMenuWidth(textWidth + (16 + 5 + 2 + 5))
      pEl.remove()

      if (cancelled) return
      if (ordered.length) {
        setLoading(false)
        const saved = savedPage()
        const startPage = saved > 0 && saved <= ordered.length ? saved : 1
        await setPage(startPage, ordered)
        setLoadedFirstPage(true)
      } else {
        toast.error('Unable to extract pages')
        setLoading(false)
      }
    }
    extract().catch((error: unknown) => console.error('ComicReader.extract failed:', error))
    return () => {
      cancelled = true
    }
    // Extracted once per item/file like legacy's immediate watcher; the parent remounts on a new item.
  }, [])

  useEffect(() => {
    const scroll = (event: WheelEvent) => imageContainerRef.current?.scrollBy({ top: event.deltaY, left: event.deltaX, behavior: 'auto' })
    const buttons = [prevButtonRef.current, nextButtonRef.current]
    for (const b of buttons) b?.addEventListener('wheel', scroll, { passive: false })
    return () => {
      for (const b of buttons) b?.removeEventListener('wheel', scroll)
    }
  }, [])

  const menuButton = 'absolute top-0 bg-bg text-gray-100 border-b border-l border-r border-gray-400 hover:bg-black-200 cursor-pointer rounded-b-md w-10 h-9 flex items-center justify-center text-center z-20'
  const metadataKeys = comicMetadata ? Object.keys(comicMetadata) : []

  return (
    <div className="w-full h-full">
      <div ref={pageMenuRef} style={{ width: pageMenuWidth + 'px', display: showPageMenu ? undefined : 'none' }} className="comic-pagemenu absolute top-9 left-8 rounded-md overflow-y-auto bg-bg shadow-lg z-20 border border-gray-400">
        {cleanedPageNames.map((file, index) => (
          <div key={file + index} className={`w-full cursor-pointer hover:bg-black-200 px-2 py-1${page === index + 1 ? ' bg-black-200' : ''}`} onClick={() => void setPage(index + 1)}>
            <p className="text-sm truncate">{file}</p>
          </div>
        ))}
      </div>
      <div ref={infoMenuRef} style={{ display: showInfoMenu ? undefined : 'none' }} className="comic-pagemenu absolute top-9 left-20 rounded-md overflow-y-auto bg-bg shadow-lg z-20 border border-gray-400 w-96">
        {metadataKeys.map((key) => (
          <div key={key} className="w-full px-2 py-1">
            <p className="text-xs">
              <strong>{key}</strong>: {metadataText(comicMetadata?.[key])}
            </p>
          </div>
        ))}
      </div>

      {numPages > 0 && (
        <div
          className={`${menuButton} left-4 sm:left-8`}
          onMouseDown={(e) => e.preventDefault()}
          onClick={(e) => {
            e.stopPropagation()
            e.preventDefault()
            setShowInfoMenu(false)
            setShowPageMenu((v) => !v)
          }}
        >
          <span className="material-symbols text-xl">menu</span>
        </div>
      )}
      {comicMetadata && (
        <div
          className={`${menuButton} left-16 sm:left-20`}
          onMouseDown={(e) => e.preventDefault()}
          onClick={(e) => {
            e.stopPropagation()
            e.preventDefault()
            setShowPageMenu(false)
            setShowInfoMenu((v) => !v)
          }}
        >
          <span className="material-symbols text-xl">more</span>
        </div>
      )}
      {pages && numPages > 0 && (
        <a href={mainImg ?? undefined} download={pages[page - 1]} className={`${menuButton} ${comicMetadata ? 'left-28 sm:left-32' : 'left-16 sm:left-20'}`}>
          <span className="material-symbols text-xl">download</span>
        </a>
      )}

      {numPages > 0 && (
        <div className="absolute top-0 right-14 sm:right-16 bg-bg text-gray-100 border-b border-l border-r border-gray-400 rounded-b-md px-2 h-9 flex items-center text-center z-20">
          <p className="font-mono">
            {page} / {numPages}
          </p>
        </div>
      )}
      {mainImg && (
        <div className="absolute top-0 right-36 sm:right-40 bg-bg text-gray-100 border-b border-l border-r border-gray-400 rounded-b-md px-2 h-9 flex items-center text-center z-20">
          <IconBtn icon="zoom_out" size={8} disabled={!(scale > MIN_SCALE)} borderless className="mr-px" ariaLabel="Zoom out" onClick={() => setScale((s) => s - 10)} />
          <IconBtn icon="zoom_in" size={8} disabled={!(scale < MAX_SCALE)} borderless className="ml-px" ariaLabel="Zoom in" onClick={() => setScale((s) => s + 10)} />
        </div>
      )}

      <div className="w-full h-full relative">
        <div ref={prevButtonRef} style={{ display: canGoPrev ? undefined : 'none' }} className="absolute top-0 left-0 h-full w-1/2 lg:w-1/3 hover:opacity-100 opacity-0 z-10 cursor-pointer" onClick={stop(prev)} onMouseDown={(e) => e.preventDefault()}>
          <div className="flex items-center justify-center h-full w-1/2">
            <span style={{ display: loadedFirstPage ? undefined : 'none' }} className="material-symbols text-5xl text-white/30 cursor-pointer hover:text-white/90">
              arrow_back_ios
            </span>
          </div>
        </div>
        <div ref={nextButtonRef} style={{ display: canGoNext ? undefined : 'none' }} className="absolute top-0 right-0 h-full w-1/2 lg:w-1/3 hover:opacity-100 opacity-0 z-10 cursor-pointer" onClick={stop(next)} onMouseDown={(e) => e.preventDefault()}>
          <div className="flex items-center justify-center h-full w-1/2 ml-auto">
            <span style={{ display: loadedFirstPage ? undefined : 'none' }} className="material-symbols text-5xl text-white/30 cursor-pointer hover:text-white/90">
              arrow_forward_ios
            </span>
          </div>
        </div>
        <div ref={imageContainerRef} className="w-full h-full relative overflow-auto">
          <div className={`h-full flex${scale > 100 ? '' : ' justify-center'}`}>{mainImg && <img style={{ minWidth: scale + '%', width: scale + '%' }} src={mainImg} className="object-contain m-auto" />}</div>
        </div>
        <div style={{ display: loading ? undefined : 'none' }} className="w-full h-full absolute top-0 left-0 flex items-center justify-center z-10">
          <LoadingIndicator />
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
