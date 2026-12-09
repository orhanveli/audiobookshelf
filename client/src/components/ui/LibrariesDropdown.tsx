import { useLocation, useNavigate } from '@tanstack/react-router'
import { useState } from 'react'
import { ensureLibrary, useLibraries } from '@/api/libraries'
import { cn } from '@/lib/cn'
import type { Library } from '@/api/types/library'
import { useStrings } from '@/lib/i18n'
import { userCan } from '@/lib/permissions'
import { useLibraryStore } from '@/stores/library'
import { useSession } from '@/stores/session'
import { LibraryIcon } from './LibraryIcon'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from './shadcn/dropdown-menu'

/**
 * Where legacy `updateLibrary` went after switching from `from` to library `to` (it matched Nuxt route names; these
 * are the same routes by path). `null` = stay (config pages).
 */
export function libraryRedirect(pathname: string, from: string, to: Library): { to: string; keepSearch: boolean } | null {
  if (pathname.startsWith('/config')) return null
  if (/^\/library\/[^/]+\/series(\/[^/]+)?\/?$/.test(pathname) && to.mediaType === 'book') return { to: `/library/${to.id}/bookshelf/series`, keepSearch: false }
  if (/^\/library\/[^/]+\/search\/?$/.test(pathname)) return { to: pathname.replace(from, to.id), keepSearch: true }
  if (pathname.startsWith('/library')) return { to: pathname.replace(from, to.id), keepSearch: false }
  return { to: `/library/${to.id}`, keepSearch: false }
}

/** Legacy `ui/LibrariesDropdown.vue` (app bar library switcher). */
export function LibrariesDropdown({ className }: { className?: string }) {
  const strings = useStrings()
  const navigate = useNavigate()
  const location = useLocation()
  const [showMenu, setShowMenu] = useState(false)
  const [disabled, setDisabled] = useState(false)
  const currentLibraryId = useLibraryStore((s) => s.currentLibraryId)
  const user = useSession((s) => s.user)
  const libraries = [...(useLibraries().data ?? [])].sort((a, b) => a.displayOrder - b.displayOrder)
  const currentLibrary = libraries.find((lib) => lib.id === currentLibraryId)
  const librariesFiltered = userCan(user, 'accessAllLibraries') ? libraries : libraries.filter((lib) => (user?.librariesAccessible || []).includes(lib.id))
  if (!currentLibrary) return null

  const updateLibrary = async (library: Library) => {
    const currLibraryId = currentLibraryId
    if (!currLibraryId || currLibraryId === library.id) return
    setDisabled(true)
    await ensureLibrary(library.id)
    const target = libraryRedirect(location.pathname, currLibraryId, library)
    if (target) await navigate({ to: target.to, search: (target.keepSearch ? location.search : {}) as never, params: {} as never })
    setDisabled(false)
  }

  return (
    <div className={cn('relative h-8 max-w-52 md:min-w-32', className)}>
      <DropdownMenu open={showMenu} onOpenChange={setShowMenu}>
        <DropdownMenuTrigger asChild disabled={disabled}>
          <button type="button" className="w-10 sm:w-full relative h-full border border-white/10 hover:border-opacity-20 rounded-sm shadow-xs px-2 text-left text-sm cursor-pointer bg-black/20 text-gray-400 hover:text-gray-200" aria-label={strings.ButtonLibrary + ': ' + currentLibrary.name}>
            <div className="flex items-center justify-center sm:justify-start">
              <LibraryIcon icon={currentLibrary.icon || 'database'} className="sm:mr-1.5" />
              <span className="hidden sm:block truncate">{currentLibrary.name}</span>
            </div>
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent sideOffset={-1} className="transition-menu z-60 w-(--radix-dropdown-menu-trigger-width) min-w-48 bg-primary border border-black-200 shadow-lg rounded-b-md py-1 overflow-auto focus:outline-hidden sm:text-sm" style={{ maxHeight: 'calc(100vh - 75px)' }}>
          {librariesFiltered.map((library) => (
            <DropdownMenuItem key={library.id} className="text-gray-400 hover:text-white data-highlighted:text-white relative py-2 cursor-pointer hover:bg-black-400 data-highlighted:bg-black-400" onSelect={() => void updateLibrary(library)}>
              <div className="flex items-center px-2">
                <LibraryIcon icon={library.icon} className="mr-1.5" />
                <span className="font-normal block truncate font-sans text-sm">{library.name}</span>
              </div>
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  )
}
