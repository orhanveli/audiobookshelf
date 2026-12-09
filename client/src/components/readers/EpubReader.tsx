import ePub, { type Book, type Location, type Rendition } from 'epubjs'
import type { BookOptions } from 'epubjs/types/book'
import { useCallback, useEffect, useImperativeHandle, useRef, useState } from 'react'
import { useCurrentLibrary } from '@/api/libraries'
import { checkSaveLocations, loadLocations } from '@/lib/ebook-locations'
import { api, apiFetch } from '@/lib/http'
import { getMediaProgress } from '@/lib/permissions'
import { useSession } from '@/stores/session'
import { ebookPath, defaultEreaderSettings, type EreaderSettings, type ReaderProps, type TocChapter } from './Reader'

/** The parts of an epubjs spine `Section` the table of contents and search use (missing from epubjs's types). */
interface Section {
  load: (request: Book['load']) => Promise<unknown>
  unload: () => void
  find: (query: string) => { cfi: string; excerpt: string }[]
  cfiFromElement: (el: Element | null) => string
  document: Document
}

interface SearchHit {
  cfi: string
  excerpt: string
  start?: number
}

/** Legacy `rendition?.manager` guard: the rendition has started rendering (`manager` is missing from epubjs's types). */
const hasManager = (r: Rendition | null) => !!(r as unknown as { manager?: unknown } | null)?.manager

/** Legacy `savedEbookLocation`: the saved location when progress is kept and it is an epub cfi. */
export function savedEbookLocation(libraryItemId: string, keepProgress: boolean): string | null {
  if (!keepProgress) return null
  const location = getMediaProgress(useSession.getState().user, libraryItemId)?.ebookLocation
  if (!location) return null
  if (!String(location).startsWith('epubcfi')) return null
  return String(location)
}

function themeRules(settings: EreaderSettings) {
  const isDark = settings.theme === 'dark'
  const isSepia = settings.theme === 'sepia'
  const fontColor = isDark ? '#fff' : isSepia ? '#5b4636' : '#000'
  const backgroundColor = isDark ? 'rgb(35 35 35)' : isSepia ? 'rgb(244, 236, 216)' : 'rgb(255, 255, 255)'
  const lineSpacing = settings.lineSpacing / 100
  const fontScale = settings.fontScale / 100
  const textStroke = settings.textStroke / 100
  return {
    '*': {
      color: `${fontColor}!important`,
      'background-color': `${backgroundColor}!important`,
      'line-height': `${lineSpacing * fontScale}rem!important`,
      '-webkit-text-stroke': `${textStroke}px ${fontColor}!important`
    },
    a: { color: `${fontColor}!important` }
  }
}

/** Legacy `findChapterFromPosition`: the deepest chapter that `position` falls in. */
function findChapterFromPosition(chapters: TocChapter[], position: number): TocChapter | undefined {
  let found: TocChapter | undefined
  for (let i = 0; i < chapters.length; i++) {
    if (position >= chapters[i].start && (!chapters[i + 1] || position < chapters[i + 1].start)) {
      found = chapters[i]
      if (chapters[i].subitems && chapters[i].subitems.length > 0) return findChapterFromPosition(chapters[i].subitems, position)
      break
    }
  }
  return found
}

/** Legacy `readers/EpubReader.vue`: epubjs, paginated, progress `PATCH /api/me/progress/:id` on `relocated`. */
export function EpubReader({ libraryItem, playerOpen, keepProgress, fileId, ref, onTouchStart, onTouchEnd, onMounted }: ReaderProps) {
  const libraryItemId = libraryItem.id
  const allowScriptedContent = !!useCurrentLibrary()?.settings?.epubsAllowScriptedContent
  const viewerRef = useRef<HTMLDivElement>(null)
  const bookRef = useRef<Book | null>(null)
  const renditionRef = useRef<Rendition | null>(null)
  const chaptersRef = useRef<TocChapter[]>([])
  const settingsRef = useRef<EreaderSettings>(defaultEreaderSettings)
  const [location, setLocation] = useState<Pick<Location, 'atStart' | 'atEnd'> | null>(null)
  // Legacy `hasPrev`/`hasNext` read `rendition.location`, undefined until the first `relocated`: both arrows show until then.
  const hasPrev = !location?.atStart
  const hasNext = !location?.atEnd

  const sizeFor = useCallback(() => {
    const width = window.innerWidth < 640 ? window.innerWidth : window.innerWidth - 200
    const height = window.innerHeight < 400 || !playerOpen ? window.innerHeight : window.innerHeight - 164
    return { width, height }
  }, [playerOpen])
  const sizeRef = useRef(sizeFor)
  sizeRef.current = sizeFor

  const applyTheme = useCallback(() => {
    const rendition = renditionRef.current
    if (!rendition) return
    for (const c of rendition.getContents() as unknown as { addStylesheetRules: (rules: object) => void }[]) c.addStylesheetRules(themeRules(settingsRef.current))
  }, [])

  const prev = () => {
    if (!hasManager(renditionRef.current)) return
    void renditionRef.current!.prev()
  }
  const next = () => {
    if (!hasManager(renditionRef.current)) return
    void renditionRef.current!.next()
  }

  useImperativeHandle(ref, () => ({
    next,
    prev,
    goToChapter: (href: string) => {
      if (!hasManager(renditionRef.current)) return
      void renditionRef.current!.display(href)
    },
    getChapters: () => chaptersRef.current,
    updateSettings: (settings: EreaderSettings) => {
      settingsRef.current = settings
      const rendition = renditionRef.current
      if (!rendition) return
      applyTheme()
      rendition.themes.fontSize(`${settings.fontScale || 100}%`)
      rendition.themes.font(settings.font)
      rendition.spread(settings.spread || 'auto')
    },
    searchBook: async (query: string) => {
      const book = bookRef.current
      if (!book) return []
      const chapters = structuredClone(chaptersRef.current)
      const sections = (book.spine as unknown as { spineItems: Section[] }).spineItems
      const results = await Promise.all(
        sections.map((item) =>
          item
            .load(book.load.bind(book))
            .then(() => item.find(query) as SearchHit[])
            .finally(() => item.unload())
        )
      )
      for (const hit of results.flat()) {
        hit.start = book.locations.percentageFromCfi(hit.cfi)
        const found = findChapterFromPosition(chapters, hit.start)
        if (found) found.searchResults.push(hit)
      }
      const keep = (o: TocChapter): boolean => {
        if (o.searchResults.length) return true
        if (o.subitems.length) return (o.subitems = o.subitems.filter(keep)).length > 0
        return false
      }
      return chapters.filter(keep)
    }
  }))

  // Event handlers registered once on the rendition; the latest props through a ref.
  const latest = useRef({ onTouchStart, onTouchEnd, keepProgress })
  latest.current = { onTouchStart, onTouchEnd, keepProgress }

  useEffect(() => {
    const updateProgress = (payload: { ebookLocation: string; ebookProgress?: number }) => {
      if (!latest.current.keepProgress) return
      api.patch(`/api/me/progress/${libraryItemId}`, payload).catch((error: unknown) => {
        console.error('EpubReader.updateProgress failed:', error)
      })
    }

    const relocated = (loc: Location) => {
      setLocation({ atStart: loc.atStart, atEnd: loc.atEnd })
      if (savedEbookLocation(libraryItemId, latest.current.keepProgress) === loc.start.cfi) return
      if (loc.end.percentage) updateProgress({ ebookLocation: loc.start.cfi, ebookProgress: loc.end.percentage })
      else updateProgress({ ebookLocation: loc.start.cfi })
    }

    const getChapters = async (book: Book) => {
      // Load the list of chapters in the book. See https://github.com/futurepress/epub.js/issues/759
      const toc = book.navigation?.toc || []
      const tocTree: TocChapter[] = []
      const resolveURL = (url: string, relativeTo: string) => {
        // see https://github.com/futurepress/epub.js/issues/1084
        const base = 'https://example.invalid/'
        return new URL(url, base + relativeTo).href.replace(base, '')
      }
      const packaging = book.packaging as unknown as { navPath?: string; ncxPath?: string }
      const basePath = packaging.navPath || packaging.ncxPath || ''
      type NavItem = { href: string; label: string; subitems?: NavItem[] }
      const createTree = async (items: NavItem[], parent: TocChapter[]) => {
        await Promise.all(
          items.map(async (tocItem, i) => {
            const href = resolveURL(tocItem.href, basePath)
            const id = href.split('#')[1]
            const item = book.spine.get(href) as unknown as Section
            await item.load(book.load.bind(book))
            const el = id ? item.document.getElementById(id) : item.document.body
            const cfi = item.cfiFromElement(el)
            parent[i] = { title: tocItem.label.trim(), subitems: [], href, cfi, start: book.locations.percentageFromCfi(cfi), end: null, id: null, searchResults: [] }
            if (tocItem.subitems) await createTree(tocItem.subitems, parent[i].subitems)
          })
        )
      }
      await createTree(toc as NavItem[], tocTree)
      chaptersRef.current = tocTree
    }

    // apiFetch (not epubjs's own XHR) so the request carries the Authorization header and goes through the 401 refresh queue.
    const customRequest = async (url: string) => {
      try {
        return await apiFetch<ArrayBuffer>(url, { responseType: 'arraybuffer' })
      } catch (error) {
        console.error('EpubReader.initEpub customRequest failed:', error)
        throw error
      }
    }

    const { width, height } = sizeRef.current()
    // width/height as legacy passed them (epubjs's Book ignores them; the rendition below sizes the view).
    const options: BookOptions & { width: number; height: number } = { width, height: height - 50, openAs: 'epub', requestMethod: customRequest }
    const book = ePub(ebookPath(libraryItemId, fileId), options)
    bookRef.current = book
    const rendition = book.renderTo(viewerRef.current!, { width, height: height * 0.8, allowScriptedContent, spread: 'auto', snap: true, manager: 'continuous', flow: 'paginated' })
    renditionRef.current = rendition

    // load saved progress
    void rendition.display(savedEbookLocation(libraryItemId, latest.current.keepProgress) || (book.locations as unknown as { start?: string }).start)
    rendition.on('rendered', applyTheme)

    book.ready
      .then(() => {
        rendition.on('relocated', relocated)
        rendition.on('keydown', (e: KeyboardEvent) => {
          const rtl = ((book as unknown as { package: unknown }).package as { metadata: { direction?: string } }).metadata.direction === 'rtl'
          const code = e.keyCode || e.which
          if (code == 37) return rtl ? next() : prev()
          if (code == 39) return rtl ? prev() : next()
        })
        rendition.on('touchstart', (e: TouchEvent) => latest.current.onTouchStart?.(e))
        rendition.on('touchend', (e: TouchEvent) => latest.current.onTouchEnd?.(e))

        // load ebook cfi locations
        const savedLocations = loadLocations(libraryItemId)
        if (savedLocations) book.locations.load(savedLocations)
        // 150: epubjs's default break, which legacy's `generate()` used
        else void book.locations.generate(150).then(() => checkSaveLocations(libraryItemId, book.locations.save()))
        return getChapters(book)
      })
      .catch((error: unknown) => {
        console.error('EpubReader.initEpub failed:', error)
      })

    onMounted?.()

    return () => {
      book.destroy()
      bookRef.current = null
      renditionRef.current = null
    }
    // Opened once per item/file like legacy's `mounted`; the parent remounts on a new item.
  }, [])

  // Legacy `resize`: on window resize and when the player opens or closes (its `playerOpen` watcher), not on mount.
  const resize = useCallback(() => {
    const { width, height } = sizeRef.current()
    renditionRef.current?.resize(width, height * 0.8)
  }, [])
  useEffect(() => {
    window.addEventListener('resize', resize)
    return () => window.removeEventListener('resize', resize)
  }, [resize])
  const lastPlayerOpen = useRef(playerOpen)
  useEffect(() => {
    if (lastPlayerOpen.current === playerOpen) return
    lastPlayerOpen.current = playerOpen
    resize()
  }, [playerOpen, resize])

  return (
    <div id="epub-reader" className="h-full w-full">
      <div className="h-full flex items-center justify-center">
        <button type="button" aria-label="Previous page" className="w-24 max-w-24 h-full hidden sm:flex items-center overflow-x-hidden justify-center opacity-50 hover:opacity-100">
          {hasPrev && (
            <span className="material-symbols text-6xl" onMouseDown={(e) => e.preventDefault()} onClick={prev}>
              chevron_left
            </span>
          )}
        </button>
        <div id="frame" className="w-full" style={{ height: '80%' }}>
          <div id="viewer" ref={viewerRef}></div>
        </div>
        <button type="button" aria-label="Next page" className="w-24 max-w-24 h-full hidden sm:flex items-center justify-center overflow-x-hidden opacity-50 hover:opacity-100">
          {hasNext && (
            <span className="material-symbols text-6xl" onMouseDown={(e) => e.preventDefault()} onClick={next}>
              chevron_right
            </span>
          )}
        </button>
      </div>
    </div>
  )
}
