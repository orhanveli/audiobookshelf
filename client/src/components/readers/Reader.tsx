import { lazy, Suspense, useCallback, useEffect, useRef, useState, type Dispatch, type FormEvent, type ReactNode, type Ref, type SetStateAction } from 'react'
import type { LibraryItem } from '@/api/types/library-item'
import { bus } from '@/lib/bus'
import { Hotkeys, type HotkeyName } from '@/lib/constants'
import { useStrings } from '@/lib/i18n'
import { usePlayerStore } from '@/stores/player'
import { useUiStore } from '@/stores/ui'
import { Modal } from '../modals/Modal'
import { RangeInput } from '../ui/RangeInput'
import { TextInput } from '../ui/TextInput'
import { ToggleBtns } from '../ui/ToggleBtns'
import './Reader.css'

export type EbookType = 'epub' | 'mobi' | 'pdf' | 'comic'

/** Legacy `Reader.vue` `ereaderSettings`, stored as JSON in localStorage `ereaderSettings`. */
export interface EreaderSettings {
  theme: 'dark' | 'sepia' | 'light'
  font: 'sans-serif' | 'serif'
  fontScale: number
  lineSpacing: number
  fontBoldness: number
  spread: 'none' | 'auto'
  textStroke: number
}

export const defaultEreaderSettings: EreaderSettings = { theme: 'dark', font: 'serif', fontScale: 100, lineSpacing: 115, fontBoldness: 100, spread: 'auto', textStroke: 0 }

/** A table-of-contents entry (legacy `EpubReader.getChapters`). */
export interface TocChapter {
  title: string
  subitems: TocChapter[]
  href: string
  cfi: string
  start: number
  end: number | null
  id: number | null
  searchResults: { cfi: string; excerpt: string }[]
}

/** What the shell calls on the open reader (legacy `$refs.readerComponent`). */
export interface ReaderHandle {
  next: () => void
  prev: () => void
  goToChapter?: (href: string) => void
  searchBook?: (query: string) => Promise<TocChapter[]>
  getChapters?: () => TocChapter[]
  updateSettings?: (settings: EreaderSettings) => void
}

export interface ReaderProps {
  libraryItem: LibraryItem
  playerOpen: boolean
  keepProgress: boolean
  fileId: string | null
  ref?: Ref<ReaderHandle | null>
  /** Touches inside the epub iframe (they do not reach `document.body`). */
  onTouchStart?: (e: TouchEvent) => void
  onTouchEnd?: (e: TouchEvent) => void
  /** Legacy `@hook:mounted`. */
  onMounted?: () => void
}

/** Legacy `ebookFormat`: the item's ebook file, or the supplementary library file `fileId`, whose extension gives the format. */
export function ebookFormatOf(item: LibraryItem, fileId: string | null): string | null {
  if (fileId) {
    const files = (item.libraryFiles ?? []) as { ino: string; metadata: { ext: string } }[]
    const file = files.find((lf) => lf.ino === fileId)
    return file ? file.metadata.ext.toLowerCase().slice(1) : null
  }
  if (item.mediaType !== 'book' || !item.media.ebookFile) return null
  const ebookFile = item.media.ebookFile
  return ebookFile.ebookFormat || ebookFile.metadata.ext.toLowerCase().slice(1)
}

export function ebookTypeOf(format: string | null): EbookType | null {
  if (format === 'mobi' || format === 'azw3') return 'mobi'
  if (format === 'epub') return 'epub'
  if (format === 'pdf') return 'pdf'
  if (format === 'cbz' || format === 'cbr') return 'comic'
  return null
}

/** `/api/items/:id/ebook[/:fileIno]`, requested with the Authorization header (never `?token=`). */
export function ebookPath(libraryItemId: string, fileId: string | null): string {
  return fileId ? `/api/items/${libraryItemId}/ebook/${fileId}` : `/api/items/${libraryItemId}/ebook`
}

// Loaded on first open: epubjs, pdf.js and libarchive stay out of the app's main chunk.
const readers = {
  epub: lazy(() => import('./EpubReader').then((m) => ({ default: m.EpubReader }))),
  mobi: lazy(() => import('./MobiReader').then((m) => ({ default: m.MobiReader }))),
  pdf: lazy(() => import('./PdfReader').then((m) => ({ default: m.PdfReader }))),
  comic: lazy(() => import('./ComicReader').then((m) => ({ default: m.ComicReader })))
}

/** Legacy `components/readers/Reader.vue`: the full-screen e-reader, mounted once by DefaultLayout. */
export function Reader() {
  const reader = useUiStore((s) => s.reader)
  // Held here, outside the open reader, like legacy's component data, which outlived each open (legacy never reset `tocOpen` on close).
  const [settings, setSettings] = useState<EreaderSettings>(defaultEreaderSettings)
  const [tocOpen, setTocOpen] = useState(false)
  if (!reader) return null
  return <ReaderShell libraryItem={reader.libraryItem} keepProgress={reader.keepProgress} fileId={reader.fileId} settings={settings} setSettings={setSettings} tocOpen={tocOpen} setTocOpen={setTocOpen} />
}

interface ShellProps {
  libraryItem: LibraryItem
  keepProgress: boolean
  fileId: string | null
  settings: EreaderSettings
  setSettings: Dispatch<SetStateAction<EreaderSettings>>
  tocOpen: boolean
  setTocOpen: Dispatch<SetStateAction<boolean>>
}

function ReaderShell({ libraryItem, keepProgress, fileId, settings, setSettings, tocOpen, setTocOpen }: ShellProps) {
  const strings = useStrings()
  const streamLibraryItem = usePlayerStore((s) => s.streamLibraryItem)
  const readerRef = useRef<ReaderHandle | null>(null)
  const settingsRef = useRef(settings)
  settingsRef.current = settings
  const [chapters, setChapters] = useState<TocChapter[]>([])
  const [isSearching, setIsSearching] = useState(false)
  const [searchResults, setSearchResults] = useState<TocChapter[]>([])
  const [searchQuery, setSearchQuery] = useState('')
  const [showSettings, setShowSettings] = useState(false)

  const ebookType = ebookTypeOf(ebookFormatOf(libraryItem, fileId))
  const isEpub = ebookType === 'epub'
  const theme = isEpub ? settings.theme : 'dark'
  const metadata = libraryItem.media.metadata as { title?: string | null; authorName?: string | null }

  const settingsUpdated = useCallback(
    (next: EreaderSettings) => {
      settingsRef.current = next
      setSettings(next)
      readerRef.current?.updateSettings?.(next)
      localStorage.setItem('ereaderSettings', JSON.stringify(next))
    },
    [setSettings]
  )

  const updateSetting = <K extends keyof EreaderSettings>(key: K, value: EreaderSettings[K]) => settingsUpdated({ ...settingsRef.current, [key]: value })

  const loadEreaderSettings = useCallback(() => {
    try {
      const stored = localStorage.getItem('ereaderSettings')
      if (!stored) return
      const parsed = JSON.parse(stored) as Partial<EreaderSettings>
      const next = { ...settingsRef.current }
      for (const key of Object.keys(next) as (keyof EreaderSettings)[]) {
        if (parsed[key] !== undefined) (next as Record<string, unknown>)[key] = parsed[key]
      }
      settingsUpdated(next)
    } catch (error) {
      console.error('Failed to load ereader settings', error)
    }
  }, [settingsUpdated])

  const readerMounted = useCallback(() => {
    if (isEpub) loadEreaderSettings()
  }, [isEpub, loadEreaderSettings])

  const close = useCallback(() => {
    setIsSearching(false)
    setSearchQuery('')
    useUiStore.getState().closeReader()
  }, [])

  const toggleToC = () => {
    setTocOpen((open) => !open)
    setChapters(readerRef.current?.getChapters?.() ?? [])
  }

  const goToChapter = (uri: string) => {
    toggleToC()
    readerRef.current?.goToChapter?.(uri)
  }

  const searchBook = async (query: string) => {
    if (query.length > 1) {
      setSearchResults((await readerRef.current?.searchBook?.(query)) ?? [])
      setIsSearching(true)
    } else {
      setIsSearching(false)
      setSearchResults([])
    }
  }

  // Legacy `registerListeners` while shown: reader hotkeys and swipe gestures on the page.
  const gesture = useRef({ startX: 0, startY: 0, startTime: 0, identifier: null as number | null })
  const touchStart = useCallback((e: TouchEvent) => {
    const g = gesture.current
    // Ignore rapid touch
    if (g.startTime && Date.now() - g.startTime < 250) return
    g.startX = e.touches[0].screenX
    g.startY = e.touches[0].screenY
    g.startTime = Date.now()
    g.identifier = e.touches[0].identifier
  }, [])
  const touchEnd = useCallback((e: TouchEvent) => {
    const g = gesture.current
    if (g.identifier !== e.changedTouches[0].identifier) return
    const endX = e.changedTouches[0].screenX
    const endY = e.changedTouches[0].screenY
    // Touch must be less than 1s. Must be > 60px drag and X distance > Y distance
    if (Date.now() - g.startTime >= 1000) return
    const distanceX = Math.abs(endX - g.startX)
    const distanceY = Math.abs(endY - g.startY)
    if (Math.hypot(g.startX - endX, g.startY - endY) < 60) return
    if (distanceX < 60 || distanceY > distanceX) return
    if (endX < g.startX) readerRef.current?.next()
    if (endX > g.startX) readerRef.current?.prev()
  }, [])

  // The settings dialog closes itself on Escape before the app's window keydown handler runs, which then sees no open
  // modal and sends the same Escape here. Recorded in the capture phase (before the dialog), so that key leaves the
  // reader open, as in legacy, where the modal tier took it.
  const showSettingsRef = useRef(showSettings)
  showSettingsRef.current = showSettings
  const keyHitSettings = useRef(false)

  useEffect(() => {
    const keyDownCapture = () => (keyHitSettings.current = showSettingsRef.current)
    const hotkey = (action: HotkeyName) => {
      if (!readerRef.current) return
      if (action === Hotkeys.EReader.NEXT_PAGE) readerRef.current.next()
      else if (action === Hotkeys.EReader.PREV_PAGE) readerRef.current.prev()
      else if (action === Hotkeys.EReader.CLOSE && !keyHitSettings.current) close()
    }
    const off = bus.on('reader-hotkey', hotkey)
    window.addEventListener('keydown', keyDownCapture, true)
    document.body.addEventListener('touchstart', touchStart)
    document.body.addEventListener('touchend', touchEnd)
    return () => {
      off()
      window.removeEventListener('keydown', keyDownCapture, true)
      document.body.removeEventListener('touchstart', touchStart)
      document.body.removeEventListener('touchend', touchEnd)
    }
  }, [close, touchStart, touchEnd])

  const ReaderComponent = ebookType ? readers[ebookType] : null
  const themeClasses = 'group-data-[theme=dark]:bg-primary group-data-[theme=dark]:text-white group-data-[theme=light]:bg-white group-data-[theme=light]:text-black group-data-[theme=sepia]:bg-[rgb(244,236,216)] group-data-[theme=sepia]:text-[#5b4636]'
  const themeItems = [
    { text: strings.LabelThemeDark, value: 'dark' as const },
    { text: strings.LabelThemeSepia, value: 'sepia' as const },
    { text: strings.LabelThemeLight, value: 'light' as const }
  ]
  const fontItems = [
    { text: 'Sans', value: 'sans-serif' as const },
    { text: 'Serif', value: 'serif' as const }
  ]
  const spreadItems = [
    { text: strings.LabelLayoutSinglePage, value: 'none' as const },
    { text: strings.LabelLayoutSplitPage, value: 'auto' as const }
  ]
  const tocList = isSearching ? searchResults : chapters

  const settingRow = (label: string, control: ReactNode, last = false) => (
    <div className={last ? 'flex items-center' : 'flex items-center mb-4'}>
      <div className="w-40">
        <p className="text-lg">{label}:</p>
      </div>
      {control}
    </div>
  )

  return (
    <div id="reader" data-theme={theme} className={`group absolute top-0 left-0 w-full z-60 data-[theme=dark]:bg-primary data-[theme=dark]:text-white data-[theme=light]:bg-white data-[theme=light]:text-black data-[theme=sepia]:bg-[rgb(244,236,216)] data-[theme=sepia]:text-[#5b4636]${streamLibraryItem ? ' reader-player-open' : ''}`}>
      <div className="absolute top-4 left-4 z-20 flex items-center">
        {isEpub && (
          <button onClick={toggleToC} type="button" aria-label="Table of contents menu" className="inline-flex opacity-80 hover:opacity-100">
            <span className="material-symbols text-2xl">menu</span>
          </button>
        )}
        {isEpub && (
          <button onClick={() => setShowSettings(true)} type="button" aria-label="Ereader settings" className="mx-4 inline-flex opacity-80 hover:opacity-100">
            <span className="material-symbols text-1.5xl">settings</span>
          </button>
        )}
      </div>

      <div className="absolute top-4 left-1/2 transform -translate-x-1/2">
        <h1 data-type={ebookType ?? undefined} className="text-lg sm:text-xl md:text-2xl mb-1 data-[type=comic]:hidden" style={{ lineHeight: 1.15, fontWeight: 100 }}>
          <span style={{ fontWeight: 600 }}>{metadata.title}</span>
          {metadata.authorName && <span className="hidden md:inline"> – </span>}
          {metadata.authorName && <span className="hidden md:inline">{metadata.authorName}</span>}
        </h1>
      </div>

      <div className="absolute top-4 right-4 z-20">
        <button onClick={close} type="button" aria-label="Close ereader" className="inline-flex opacity-80 hover:opacity-100">
          <span className="material-symbols text-2xl">close</span>
        </button>
      </div>

      {ReaderComponent && (
        <Suspense fallback={null}>
          <ReaderComponent key={`${libraryItem.id}-${fileId}`} ref={readerRef} libraryItem={libraryItem} playerOpen={!!streamLibraryItem} keepProgress={keepProgress} fileId={fileId} onTouchStart={touchStart} onTouchEnd={touchEnd} onMounted={readerMounted} />
        </Suspense>
      )}

      {/* TOC side nav */}
      {tocOpen && (
        <div
          className="w-full h-full overflow-y-scroll absolute inset-0 bg-black/20 z-20"
          onClick={(e) => {
            e.stopPropagation()
            e.preventDefault()
            toggleToC()
          }}
        />
      )}
      {isEpub && (
        <div
          className={`w-96 h-full max-h-full absolute top-0 left-0 shadow-xl transition-transform z-30 ${themeClasses} ${tocOpen ? 'translate-x-0' : '-translate-x-96'}`}
          onClick={(e) => {
            e.stopPropagation()
            e.preventDefault()
          }}
        >
          <div className="flex flex-col p-4 h-full">
            <div className="flex items-center mb-2">
              <button onClick={toggleToC} type="button" aria-label="Close table of contents" className="inline-flex opacity-80 hover:opacity-100">
                <span className="material-symbols text-2xl">arrow_back</span>
              </button>
              <p className="text-lg font-semibold ml-2">{strings.HeaderTableOfContents}</p>
            </div>
            <form
              onSubmit={(e: FormEvent) => {
                e.preventDefault()
                void searchBook(searchQuery)
              }}
            >
              <TextInput
                clearable
                value={searchQuery}
                onChange={setSearchQuery}
                onClear={() => {
                  setSearchQuery('')
                  void searchBook('')
                }}
                placeholder={strings.PlaceholderSearch}
                customInputClass="text-inherit !bg-inherit"
                className="h-8 w-full text-sm flex mb-2"
              />
            </form>

            <div className="overflow-y-auto">
              {isSearching && !searchResults.length && (
                <div className="w-full h-40 justify-center">
                  <p className="text-center text-xl py-4">{strings.MessageNoResults}</p>
                </div>
              )}

              <ul>
                {tocList.map((chapter, i) => (
                  <li key={chapter.id ?? `${chapter.href}-${i}`} className="py-1">
                    <TocLink href={chapter.href} title={chapter.title} onGo={goToChapter} />
                    {chapter.searchResults.map((r) => (
                      <SearchResultLink key={r.cfi} result={r} onGo={goToChapter} />
                    ))}
                    {chapter.subitems.length > 0 && (
                      <ul>
                        {chapter.subitems.map((sub, j) => (
                          <li key={sub.id ?? `${sub.href}-${j}`} className="py-1 pl-4">
                            <TocLink href={sub.href} title={sub.title} onGo={goToChapter} />
                            {sub.searchResults.map((r) => (
                              <SearchResultLink key={r.cfi} result={r} onGo={goToChapter} />
                            ))}
                          </li>
                        ))}
                      </ul>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          </div>
        </div>
      )}

      {/* ereader settings modal */}
      <Modal
        open={showSettings}
        onOpenChange={setShowSettings}
        name="ereader-settings-modal"
        title={strings.HeaderEreaderSettings}
        width={500}
        height="unset"
        outerContent={
          <div className="absolute top-0 left-0 p-5 w-3/4 overflow-hidden">
            <p className="text-xl md:text-3xl text-white truncate">{strings.HeaderEreaderSettings}</p>
          </div>
        }
      >
        <div className="px-2 py-4 md:p-8 w-full text-base rounded-lg bg-bg shadow-lg border border-black-300 relative overflow-x-hidden overflow-y-auto" style={{ maxHeight: '80vh' }}>
          {settingRow(strings.LabelTheme, <ToggleBtns value={settings.theme} items={themeItems} onChange={(v) => updateSetting('theme', v)} />)}
          {settingRow(strings.LabelFontFamily, <ToggleBtns value={settings.font} items={fontItems} onChange={(v) => updateSetting('font', v)} />)}
          {settingRow(strings.LabelFontScale, <RangeInput value={settings.fontScale} min={5} max={300} step={5} onChange={(v) => updateSetting('fontScale', v)} />)}
          {settingRow(strings.LabelLineSpacing, <RangeInput value={settings.lineSpacing} min={100} max={300} step={5} onChange={(v) => updateSetting('lineSpacing', v)} />)}
          {settingRow(strings.LabelFontBoldness, <RangeInput value={settings.textStroke} min={0} max={300} step={5} onChange={(v) => updateSetting('textStroke', v)} />)}
          {settingRow(strings.LabelLayout, <ToggleBtns value={settings.spread} items={spreadItems} onChange={(v) => updateSetting('spread', v)} />, true)}
        </div>
      </Modal>
    </div>
  )
}

function TocLink({ href, title, onGo }: { href: string; title: string; onGo: (href: string) => void }) {
  return (
    <a
      href={href}
      className="opacity-80 hover:opacity-100"
      onClick={(e) => {
        e.preventDefault()
        onGo(href)
      }}
    >
      {title}
    </a>
  )
}

function SearchResultLink({ result, onGo }: { result: { cfi: string; excerpt: string }; onGo: (cfi: string) => void }) {
  return (
    <div className="text-sm py-1 pl-4">
      <a
        href={result.cfi}
        className="opacity-50 hover:opacity-100"
        onClick={(e) => {
          e.preventDefault()
          onGo(result.cfi)
        }}
      >
        {result.excerpt}
      </a>
    </div>
  )
}
