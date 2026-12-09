import { Outlet } from '@tanstack/react-router'
import { useEffect, useState } from 'react'
import { ConfigSideNav } from '@/components/app/ConfigSideNav'
import { useStrings, type Strings } from '@/lib/i18n'
import { useRouteName } from '@/lib/route-name'
import { toast } from '@/lib/toast'
import { useWindowSize } from '@/lib/use-window-size'
import { usePlayerStore } from '@/stores/player'
import { useUiStore } from '@/stores/ui'
import './config.css'

const pageHeaders: Record<string, keyof Strings> = {
  log: 'HeaderLogs',
  backups: 'HeaderBackups',
  libraries: 'HeaderLibraries',
  notifications: 'HeaderNotifications',
  sessions: 'HeaderListeningSessions',
  stats: 'HeaderYourStats',
  users: 'HeaderUsers',
  'api-keys': 'HeaderApiKeys',
  'item-metadata-utils': 'HeaderItemMetadataUtils',
  'rss-feeds': 'HeaderRSSFeeds',
  email: 'HeaderEmail',
  authentication: 'HeaderAuthentication'
}

/** Legacy `pages/config.vue`: the settings side nav around every `/config/*` page. */
export function Page() {
  const strings = useStrings()
  const routeName = useRouteName()
  const { isMobilePortrait } = useWindowSize()
  const streaming = usePlayerStore((s) => !!s.streamLibraryItem)
  const [sideDrawerOpen, setSideDrawerOpen] = useState(false)

  const pageName = routeName.split('-').slice(1).join('-')
  const currentPage = strings[pageHeaders[pageName] ?? 'HeaderSettings']

  useEffect(() => setSideDrawerOpen(false), [currentPage])

  const setDeveloperMode = () => {
    const value = !useUiStore.getState().developerMode
    useUiStore.getState().setDeveloperMode(value)
    toast.info(`Developer Mode ${value ? 'Enabled' : 'Disabled'}`)
  }

  return (
    <div id="page-wrapper" className={`page p-2 md:p-6 overflow-y-auto relative ${streaming ? 'streaming' : ''}`}>
      <ConfigSideNav isOpen={sideDrawerOpen} onIsOpenChange={setSideDrawerOpen} />
      <div className={`configContent page-${currentPage}`}>
        {isMobilePortrait && (
          <div
            className="w-full pb-4 px-2 flex border-b border-white/10 mb-2 cursor-pointer"
            onClick={(e) => {
              e.stopPropagation()
              e.preventDefault()
              setSideDrawerOpen((open) => !open)
            }}
          >
            <span className="material-symbols text-2xl cursor-pointer">arrow_forward</span>
            <p className="pl-3 capitalize">{currentPage}</p>
          </div>
        )}
        <Outlet />
      </div>
      <div className="fixed bottom-0 right-0 w-10 h-10" onDoubleClick={setDeveloperMode} />
    </div>
  )
}
