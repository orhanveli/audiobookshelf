import { Link } from '@tanstack/react-router'
import { useRef, useState } from 'react'
import { CLIENT_VERSION } from '@/config'
import { useStrings } from '@/lib/i18n'
import { isAdminOrUp } from '@/lib/permissions'
import { useRouteName } from '@/lib/route-name'
import { useClickOutside } from '@/lib/use-click-outside'
import { useWindowSize } from '@/lib/use-window-size'
import { useVersionData } from '@/lib/version-check'
import { useLibraryStore } from '@/stores/library'
import { usePlayerStore } from '@/stores/player'
import { useSession } from '@/stores/session'
import { ViewModal as ChangelogViewModal } from '../modals/changelog/ViewModal'

/** Legacy `app/ConfigSideNav.vue`; `isOpen` is the mobile-portrait drawer state (legacy `.sync`). */
export function ConfigSideNav({ isOpen, onIsOpenChange }: { isOpen: boolean; onIsOpenChange: (open: boolean) => void }) {
  const strings = useStrings()
  const routeName = useRouteName()
  const { isMobilePortrait } = useWindowSize()
  const source = useSession((s) => s.source)
  const userIsAdminOrUp = useSession((s) => isAdminOrUp(s.user))
  const currentLibraryId = useLibraryStore((s) => s.currentLibraryId)
  const streaming = usePlayerStore((s) => !!s.streamLibraryItem)
  const versionData = useVersionData().data
  const [showChangelogModal, setShowChangelogModal] = useState(false)
  const navRef = useRef<HTMLDivElement>(null)

  const configRoutes = userIsAdminOrUp
    ? [
        { id: 'config', title: strings.HeaderSettings, path: '/config' },
        { id: 'config-libraries', title: strings.HeaderLibraries, path: '/config/libraries' },
        { id: 'config-users', title: strings.HeaderUsers, path: '/config/users' },
        { id: 'config-api-keys', title: strings.HeaderApiKeys, path: '/config/api-keys' },
        { id: 'config-sessions', title: strings.HeaderListeningSessions, path: '/config/sessions' },
        { id: 'config-backups', title: strings.HeaderBackups, path: '/config/backups' },
        { id: 'config-log', title: strings.HeaderLogs, path: '/config/log' },
        { id: 'config-notifications', title: strings.HeaderNotifications, path: '/config/notifications' },
        { id: 'config-email', title: strings.HeaderEmail, path: '/config/email' },
        { id: 'config-item-metadata-utils', title: strings.HeaderItemMetadataUtils, path: '/config/item-metadata-utils' },
        { id: 'config-rss-feeds', title: strings.HeaderRSSFeeds, path: '/config/rss-feeds' },
        { id: 'config-authentication', title: strings.HeaderAuthentication, path: '/config/authentication' },
        ...(currentLibraryId
          ? [
              { id: 'library-stats', title: strings.HeaderLibraryStats, path: `/library/${currentLibraryId}/stats` },
              { id: 'config-stats', title: strings.HeaderYourStats, path: '/config/stats' }
            ]
          : [])
      ]
    : [{ id: 'config-stats', title: strings.HeaderYourStats, path: '/config/stats' }]

  const drawerOpen = !isMobilePortrait || isOpen
  const wrapperClass = `${drawerOpen ? 'translate-x-0' : '-translate-x-44'} ${isMobilePortrait ? 'z-50' : 'z-40'}`

  useClickOutside(navRef, () => {
    if (isOpen) onIsOpenChange(false)
  })

  return (
    <div role="toolbar" aria-orientation="vertical" aria-label="Config Sidebar">
      <div ref={navRef} role="navigation" aria-label="Config Navigation" className={`w-44 fixed left-0 top-16 bg-bg/100 md:bg-bg/70 shadow-lg border-r border-white/5 py-3 transform transition-transform mb-12 overflow-y-auto ${wrapperClass} ${streaming ? 'h-[calc(100%-270px)]' : 'h-[calc(100%-110px)]'}`}>
        {isMobilePortrait && (
          <div className="flex items-center justify-end pb-2 px-4 mb-1" onClick={() => onIsOpenChange(false)}>
            <span className="material-symbols text-2xl">arrow_back</span>
          </div>
        )}

        {configRoutes.map((route) => (
          // Legacy's active-marker bar compared `route.iod` (a typo), so it never showed; not rendered here (ledger).
          <Link key={route.id} to={route.path} className={`w-full px-3 h-12 border-b border-primary/30 flex items-center cursor-pointer relative ${routeName === route.id ? 'bg-primary/70' : 'hover:bg-primary/30'}`}>
            <p className="leading-4">{route.title}</p>
          </Link>
        ))}

        <ChangelogViewModal open={showChangelogModal} onOpenChange={setShowChangelogModal} versionData={versionData} />
      </div>

      <div className={`w-44 h-12 px-4 border-t bg-bg border-black/20 fixed left-0 flex flex-col justify-center ${wrapperClass}`} style={{ bottom: streaming ? '160px' : '0px' }}>
        <div className="flex items-center justify-between">
          <button type="button" className="underline font-mono text-sm" onClick={() => setShowChangelogModal(true)}>
            v{CLIENT_VERSION}
          </button>

          <p className="text-xs text-gray-300 italic">{source}</p>
        </div>
        {versionData?.hasUpdate && (
          <a href={versionData.githubTagUrl} target="_blank" className="text-warning text-xs">
            Latest: {versionData.latestVersion}
          </a>
        )}
      </div>
    </div>
  )
}
