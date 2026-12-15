import { apiErrorText } from '@/lib/http'
import { useEffect, useState, type ComponentType } from 'react'
import { fetchExpandedItem } from '@/api/item-edit'
import type { LibraryItem } from '@/api/types/library-item'
import { bus } from '@/lib/bus'
import type { ItemEditTabProps } from '@/lib/item-edit'

import { useStrings, type Strings } from '@/lib/i18n'
import { isAdminOrUp, userCan } from '@/lib/permissions'
import { useSocketEvent } from '@/lib/socket'
import { toast } from '@/lib/toast'
import { useSession } from '@/stores/session'
import { useUiStore, type EditItemTab } from '@/stores/ui'
import { Modal } from '../Modal'
import { Chapters } from './tabs/Chapters'
import { Cover } from './tabs/Cover'
import { Details } from './tabs/Details'
import { Episodes } from './tabs/Episodes'
import { Files } from './tabs/Files'
import { Match } from './tabs/Match'
import { Schedule } from './tabs/Schedule'
import { Tools } from './tabs/Tools'

interface TabDef {
  id: EditItemTab
  title: (s: Strings) => string
  component: ComponentType<ItemEditTabProps>
  mediaType?: 'book' | 'podcast'
  admin?: boolean
}

/** Legacy `tabs`, in its order. */
const tabs: TabDef[] = [
  { id: 'details', title: (s) => s.HeaderDetails, component: Details },
  { id: 'cover', title: (s) => s.HeaderCover, component: Cover },
  { id: 'chapters', title: (s) => s.HeaderChapters, component: Chapters, mediaType: 'book' },
  { id: 'episodes', title: (s) => s.HeaderEpisodes, component: Episodes, mediaType: 'podcast' },
  { id: 'files', title: (s) => s.HeaderFiles, component: Files },
  { id: 'match', title: (s) => s.HeaderMatch, component: Match },
  { id: 'tools', title: (s) => s.HeaderTools, component: Tools, mediaType: 'book', admin: true },
  { id: 'schedule', title: (s) => s.HeaderSchedule, component: Schedule, mediaType: 'podcast', admin: true }
]

/**
 * Legacy `availableTabs`. `mediaType` is the shown item's (legacy's fetched `libraryItem`, `null` before it loads), while
 * `isMissing` and `isEBookOnly` follow legacy's sources: the selected item and the shown item's media.
 */
export function availableTabs(o: { canUpdate: boolean; canDownload: boolean; isAdminOrUp: boolean; mediaType: string | null; isMissing: boolean; isEBookOnly: boolean }): TabDef[] {
  if (!o.canUpdate && !o.canDownload) return []
  return tabs.filter((tab) => {
    if (tab.mediaType && o.mediaType !== tab.mediaType) return false
    if (tab.admin && !o.isAdminOrUp) return false
    if (tab.id === 'tools' && o.isMissing) return false
    if (tab.id === 'chapters' && o.isEBookOnly) return false
    if ((tab.id === 'tools' || tab.id === 'files') && o.canDownload) return true
    if (tab.id !== 'tools' && tab.id !== 'files' && o.canUpdate) return true
    return false
  })
}

const isEBookOnly = (item: LibraryItem | null) => {
  const media = item?.media as { ebookFile?: unknown; tracks?: unknown[] } | undefined
  return !!media?.ebookFile && !media.tracks?.length
}

/** Legacy `setHeight`: phones in landscape get a smaller top margin and more height. */
function measure() {
  const smAndBelow = window.innerWidth < 1024 && window.innerWidth > window.innerHeight
  return { marginTop: smAndBelow ? 90 : 75, availableHeight: window.innerHeight - (smAndBelow ? 95 : 150) }
}

/** Legacy `components/modals/item/EditModal.vue`. Mounted once by GlobalModals; reads the `editItem` slot. */
export function EditModal() {
  const strings = useStrings()
  const slot = useUiStore((s) => s.modals.editItem)
  const bookshelfBookIds = useUiStore((s) => s.bookshelfBookIds)
  const user = useSession((s) => s.user)
  const [libraryItem, setLibraryItem] = useState<LibraryItem | null>(null)
  const [processing, setProcessing] = useState(false)
  const [selectedTab, setSelectedTab] = useState<EditItemTab>('details')
  const [size, setSize] = useState(measure)
  const show = !!slot
  const selectedLibraryItem = slot?.libraryItem ?? null
  const selectedLibraryItemId = selectedLibraryItem?.id

  const perms = { canUpdate: userCan(user, 'update'), canDownload: userCan(user, 'download'), isAdminOrUp: isAdminOrUp(user), isMissing: !!selectedLibraryItem?.isMissing }
  const shownTabs = availableTabs({ ...perms, mediaType: libraryItem?.mediaType ?? null, isEBookOnly: isEBookOnly(libraryItem) })
  const close = () => useUiStore.getState().closeGlobalModal('editItem')

  // Legacy `show` watcher: on open, pick the tab, then fetch the item. Prev/next later changes the slot's item without
  // re-running this (legacy `setSelectedLibraryItem` does not toggle `show`).
  useEffect(() => {
    const current = useUiStore.getState().modals.editItem
    if (!show || !current) return
    // Legacy computes the tabs here with its previous `libraryItem` (the item last shown); the slot item stands in.
    const openTabs = availableTabs({ ...perms, mediaType: current.libraryItem.mediaType, isEBookOnly: isEBookOnly(current.libraryItem) }).map((t) => t.id)
    if (!openTabs.length) {
      close()
      return
    }
    const wanted = current.tab ?? 'details'
    setSelectedTab(openTabs.includes(wanted) ? wanted : openTabs[0])
    setLibraryItem(null)
    setProcessing(true)
    let cancelled = false
    // Not Task 1's cached useLibraryItem / qk.item (brief): legacy GETs ?expanded=1 afresh on every open and prev/next.
    fetchExpandedItem(current.libraryItem.id)
      .then((item) => !cancelled && setLibraryItem(item))
      .catch((error) => {
        if (cancelled) return
        console.error('Failed to fetch audiobook', current.libraryItem.id, error)
        close()
      })
      .finally(() => !cancelled && setProcessing(false))
    return () => {
      cancelled = true
    }
  }, [show])

  // Legacy `orientationchange` listener.
  useEffect(() => {
    if (!show) return
    const onOrientation = () => setTimeout(() => setSize(measure()), 50)
    window.addEventListener('orientationchange', onOrientation)
    return () => window.removeEventListener('orientationchange', onOrientation)
  }, [show])

  // Legacy `<id>_updated` bus event (from the socket's `item_updated` / `items_updated`): replace the item, which
  // re-inits the forms even with unsaved changes (P4-R19).
  const itemUpdated = (item: LibraryItem) => {
    if (show && item.id === selectedLibraryItemId) setLibraryItem(item)
  }
  useSocketEvent('item_updated', itemUpdated)
  useSocketEvent('items_updated', (items) => items.forEach(itemUpdated))

  const currentBookshelfIndex = bookshelfBookIds.length ? bookshelfBookIds.findIndex((bid) => bid === selectedLibraryItemId) : 0
  const canGoPrev = !!bookshelfBookIds.length && currentBookshelfIndex > 0
  const canGoNext = !!bookshelfBookIds.length && currentBookshelfIndex < bookshelfBookIds.length - 1

  const goToBook = async (index: number) => {
    // Remove focus from active input
    ;(document.activeElement as HTMLElement | null)?.blur?.()
    const bookId = bookshelfBookIds[index]
    setProcessing(true)
    const book = await fetchExpandedItem(bookId).catch((error) => {
      toast.error(apiErrorText(error, 'Failed to fetch book'))
      return null
    })
    setProcessing(false)
    if (!book) {
      console.error('Book not found', bookId)
      return
    }
    setLibraryItem(book)
    // Legacy `setSelectedLibraryItem`: the slot now points at this book.
    const ui = useUiStore.getState()
    const current = ui.modals.editItem
    if (current) useUiStore.setState({ modals: { ...ui.modals, editItem: { ...current, libraryItem: book } } })
  }
  const goPrevBook = () => {
    if (currentBookshelfIndex - 1 < 0) return
    void goToBook(currentBookshelfIndex - 1)
  }
  const goNextBook = () => {
    if (currentBookshelfIndex >= bookshelfBookIds.length - 1) return
    void goToBook(currentBookshelfIndex + 1)
  }

  const latest = { goPrevBook, goNextBook }
  useEffect(() => {
    if (!show) return
    return bus.on('modal-hotkey', (action) => {
      if (action === 'ArrowRight') latest.goNextBook()
      else if (action === 'ArrowLeft') latest.goPrevBook()
    })
  })

  const selectTab = (tab: EditItemTab) => {
    if (selectedTab === tab) return
    if (shownTabs.find((t) => t.id === tab)) {
      setSelectedTab(tab)
      setProcessing(false)
    }
  }

  const title = (libraryItem?.media?.metadata?.title as string | null | undefined) || 'No Title'
  const TabComponent = tabs.find((t) => t.id === selectedTab)?.component

  return (
    <Modal
      open={show}
      onOpenChange={(open) => !open && close()}
      name="edit-book"
      title={title}
      width={800}
      height={Math.min(size.availableHeight, 650)}
      processing={processing}
      contentMarginTop={size.marginTop}
      outerContent={
        <div className="absolute top-0 left-0 p-4 landscape:px-4 landscape:py-2 md:portrait:p-5 lg:p-5 w-2/3 overflow-hidden pointer-events-none">
          <h1 className="text-xl md:portrait:text-3xl md:landscape:text-lg lg:text-3xl text-white truncate pointer-events-none">{title}</h1>
        </div>
      }
    >
      <div role="tablist" className="absolute -top-10 left-0 z-10 w-full flex">
        {shownTabs.map((tab) => (
          <button key={tab.id} role="tab" aria-selected={selectedTab === tab.id} className={`w-28 rounded-t-lg flex items-center justify-center mr-0.5 sm:mr-1 cursor-pointer hover:bg-bg border-t border-l border-r border-black-300 text-xs sm:text-base ${selectedTab === tab.id ? 'bg-bg pb-px h-[41px]' : 'bg-primary text-gray-400 h-10'}`} onClick={() => selectTab(tab.id)}>
            {tab.title(strings)}
          </button>
        ))}
      </div>

      <div role="tabpanel" className="w-full h-full max-h-full text-sm rounded-b-lg rounded-tr-lg bg-bg shadow-lg border border-black-300 relative">
        {libraryItem && show && TabComponent && <TabComponent key={selectedTab} libraryItem={libraryItem} processing={processing} setProcessing={setProcessing} onClose={close} onSelectTab={selectTab} />}
      </div>

      <div className="absolute -left-24 top-0 bottom-0 h-full pointer-events-none flex items-center px-6" style={{ display: canGoPrev ? undefined : 'none' }}>
        <button className="material-symbols text-5xl text-white/50 hover:text-white/90 cursor-pointer pointer-events-auto" aria-label={strings.ButtonNext} onClick={(e) => (e.stopPropagation(), e.preventDefault(), goPrevBook())} onMouseDown={(e) => e.preventDefault()}>
          arrow_back_ios
        </button>
      </div>
      <div className="absolute -right-24 top-0 bottom-0 h-full pointer-events-none flex items-center px-6" style={{ display: canGoNext ? undefined : 'none' }}>
        <button className="material-symbols text-5xl text-white/50 hover:text-white/90 cursor-pointer pointer-events-auto" aria-label={strings.ButtonPrevious} onClick={(e) => (e.stopPropagation(), e.preventDefault(), goNextBook())} onMouseDown={(e) => e.preventDefault()}>
          arrow_forward_ios
        </button>
      </div>
    </Modal>
  )
}
