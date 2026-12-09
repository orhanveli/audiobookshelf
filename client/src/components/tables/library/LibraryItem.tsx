import { useState } from 'react'
import { useTasks } from '@/api/tasks'
import type { Library } from '@/api/types/library'
import { cn } from '@/lib/cn'
import { api, ApiError } from '@/lib/http'
import { getString, useStrings } from '@/lib/i18n'
import { toast } from '@/lib/toast'
import { useUiStore } from '@/stores/ui'
import { Dialog } from '../../modals/Dialog'
import { Btn, SpinnerSvg } from '../../ui/Btn'
import { ContextMenuDropdown } from '../../ui/ContextMenuDropdown'
import { LibraryIcon } from '../../ui/LibraryIcon'
import type { HandleProps } from './SortableRows'

/** Legacy `tables/library/LibraryItem.vue`: one row of the libraries list. */
export function LibraryItem({ library, selected, dragging, handle, onEdit, onClick }: { library: Library; selected: boolean; dragging: boolean; handle: HandleProps; onEdit: (library: Library) => void; onClick: (library: Library) => void }) {
  const strings = useStrings()
  const [mouseover, setMouseover] = useState(false)
  const [isDeleting, setIsDeleting] = useState(false)
  const [showMobileMenu, setShowMobileMenu] = useState(false)
  const tasks = useTasks().data?.tasks
  const isHovering = mouseover && !dragging
  // Legacy `tasks/getRunningLibraryScanTask`
  const isScanning = !!tasks?.some((t) => ['library-scan', 'library-match-all'].includes(t.action) && t.data?.libraryId === library.id && !t.isFinished)
  const isBookLibrary = library.mediaType === 'book'

  const contextMenuItems = [{ text: strings.ButtonEdit, action: 'edit', value: 'edit' }, { text: strings.ButtonScan, action: 'scan', value: 'scan' }, ...(isBookLibrary ? [{ text: strings.ButtonMatchBooks, action: 'match-books', value: 'match-books' }] : []), { text: strings.ButtonDelete, action: 'delete', value: 'delete' }]

  const scan = async () => {
    try {
      // Legacy `libraries/requestLibraryScan`; a rescan (`force=1`) has no menu entry any more (see PORTING.md).
      await api.post(`/api/libraries/${library.id}/scan`, undefined, { query: { force: 0 } })
    } catch (error) {
      console.error('Failed to start scan', error)
      toast.error(strings.ToastLibraryScanFailedToStart)
    }
  }

  const matchAll = async () => {
    try {
      await api.get(`/api/libraries/${library.id}/matchall`)
    } catch (error) {
      console.error('Failed', error)
      // Legacy read an undefined `err` here and threw; use the response text it meant to show.
      const errorMsg = error instanceof ApiError && typeof error.data === 'string' ? error.data : ''
      toast.error(errorMsg || 'Match all failed')
    }
  }

  const deleteClick = () =>
    useUiStore.getState().showConfirm({
      message: getString('MessageConfirmDeleteLibrary', [library.name]),
      type: 'yesNo',
      callback: async (confirmed) => {
        if (!confirmed) return
        setIsDeleting(true)
        try {
          const data = await api.delete<{ error?: string } | null>(`/api/libraries/${library.id}`)
          if (data?.error) toast.error(data.error)
          else toast.success(strings.ToastLibraryDeleteSuccess)
        } catch (error) {
          console.error('Failed to delete library', error)
          toast.error(strings.ToastLibraryDeleteFailed)
        }
        setIsDeleting(false)
      }
    })

  const contextMenuAction = (action: string) => {
    setShowMobileMenu(false)
    if (action === 'edit') onEdit(library)
    else if (action === 'scan') void scan()
    else if (action === 'match-books') void matchAll()
    else if (action === 'delete') deleteClick()
  }

  const { ref: handleRef, ...handleProps } = handle
  return (
    <div className={cn('w-full pl-2 pr-4 md:px-4 h-12 border border-white/10 flex items-center relative -mt-px', selected ? 'bg-primary/50' : 'hover:bg-primary/25')} onMouseOver={() => setMouseover(true)} onMouseLeave={() => setMouseover(false)}>
      {selected && <div className="absolute top-0 left-0 h-full w-0.5 bg-warning z-10" />}
      {!isScanning ? (
        <LibraryIcon icon={library.icon} size={6} fontSize="text-lg md:text-xl" className={isHovering ? 'text-white/90' : 'text-white/50'} />
      ) : (
        <svg viewBox="0 0 24 24" className="h-6 w-6 text-white/50 animate-spin">
          <path fill="currentColor" d="M12,4V2A10,10 0 0,0 2,12H4A8,8 0 0,1 12,4Z" />
        </svg>
      )}
      <p data-testid="library-name" className="text-base md:text-xl pl-2 md:pl-4 hover:underline cursor-pointer" onClick={(e) => (e.stopPropagation(), onClick(library))}>
        {library.name}
      </p>

      <div className="grow" />

      {/* Scan button only shown on desktop */}
      {!isScanning && !isDeleting && (
        <Btn color="bg-bg" className="hidden md:block mx-2 text-xs" paddingY={1} paddingX={3} onClick={(e) => (e.stopPropagation(), void scan())}>
          {strings.ButtonScan}
        </Btn>
      )}

      {/* Desktop context menu icon */}
      {!isScanning && !isDeleting && <ContextMenuDropdown items={contextMenuItems} iconClass={`text-1.5xl text-gray-${isHovering ? 50 : 400}`} className="hidden! md:block!" onAction={({ action }) => contextMenuAction(action)} />}

      {/* Mobile context menu icon */}
      {!isScanning && !isDeleting && (
        <span className="block! md:hidden! material-symbols text-xl text-gray-300 ml-3 cursor-pointer" onClick={(e) => (e.stopPropagation(), setShowMobileMenu(true))}>
          more_vert
        </span>
      )}

      {isDeleting && (
        <div className="text-xl text-gray-300 ml-3 animate-spin">
          <SpinnerSvg />
        </div>
      )}
      <span ref={handleRef} {...handleProps} className="material-symbols drag-handle text-xl text-gray-400 hover:text-gray-50 ml-2 md:ml-4">
        reorder
      </span>

      {/* For mobile */}
      <Dialog open={showMobileMenu} onOpenChange={setShowMobileMenu} title={library.name} items={contextMenuItems} onAction={contextMenuAction} />
    </div>
  )
}
