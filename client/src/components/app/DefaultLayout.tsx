import { Outlet, useLocation, useRouter, useRouterState } from '@tanstack/react-router'
import { useEffect, useRef } from 'react'
import { useLibraries } from '@/api/libraries'
import { useTasks } from '@/api/tasks'
import { useGlobalSocketHandlers } from '@/lib/global-socket-handlers'
import { useHotkeys } from '@/lib/hotkeys'
import { useLanguage } from '@/lib/i18n'
import { useRouteName } from '@/lib/route-name'
import { SocketProvider } from '@/lib/socket'
import { toast } from '@/lib/toast'
import { queryClient } from '@/api/query-client'
import { checkForUpdate, versionDataKey, type VersionData } from '@/lib/version-check'
import { useLibraryStore } from '@/stores/library'
import { useUiStore } from '@/stores/ui'
import { Confirm } from '../prompt/Confirm'
import { Reader } from '../readers/Reader'
import { Appbar } from './Appbar'
import { GlobalModals } from './GlobalModals'
import { MediaPlayerContainer } from './MediaPlayerContainer'
import { SideRail } from './SideRail'
import './DefaultLayout.css'

/** Legacy `showUpdateToast`: once per latest version (closing it stores `ignoreVersion`). */
function showUpdateToast(versionData: VersionData) {
  const ignoreVersion = localStorage.getItem('ignoreVersion')
  if (ignoreVersion && ignoreVersion === versionData.latestVersion) {
    console.warn(`Update is available but user chose to dismiss it! v${versionData.latestVersion}`)
    return
  }
  toast.info(`Update is available!\nCheck release notes for v${versionData.latestVersion}`, {
    position: 'top-center',
    toastClassName: 'cursor-pointer',
    bodyClassName: 'custom-class-1',
    progressBar: true,
    timeout: 20000,
    closeOnClick: false,
    onClick: () => window.open(versionData.githubTagUrl, '_blank'),
    onClose: () => localStorage.setItem('ignoreVersion', versionData.latestVersion)
  })
}

function Layout() {
  const router = useRouter()
  const location = useLocation()
  const routeName = useRouteName()
  const currentLibraryId = useLibraryStore((s) => s.currentLibraryId)
  const currentLang = useLanguage((s) => s.current)
  // Legacy `libraries/load` and `loadTasks` on mount.
  useLibraries()
  useTasks()
  useGlobalSocketHandlers()
  useHotkeys()

  const isShowingSideRail = !!routeName && !routeName.startsWith('config') && !!currentLibraryId
  const isShowingToolbar = isShowingSideRail && routeName !== 'upload' && routeName !== 'account'

  // Legacy `updateBodyClass` (mount and every route change): the toast offsets follow the bars.
  useEffect(() => {
    document.body.classList.remove('no-bars', isShowingToolbar ? 'app-bar' : 'app-bar-and-toolbar')
    document.body.classList.add(isShowingToolbar ? 'app-bar-and-toolbar' : 'app-bar')
  }, [isShowingToolbar, location.pathname])

  const resolvedHref = useRouterState({ select: (s) => s.resolvedLocation?.href })
  // Legacy `$route` watcher: a route change closes the item edit modal and clears the batch selection.
  useEffect(() => {
    const ui = useUiStore.getState()
    if (ui.modals.editItem) ui.closeGlobalModal('editItem')
    ui.resetSelectedMediaItems()
  }, [resolvedHref])

  useEffect(() => {
    document.documentElement.lang = currentLang
  }, [currentLang])

  // Legacy `mounted`: once per layout mount (StrictMode runs mount effects twice; the toasts must not double).
  const mounted = useRef(false)
  useEffect(() => {
    if (mounted.current) return
    mounted.current = true
    checkForUpdate()
      .then((hasUpdate) => {
        const versionData = queryClient.getQueryData<VersionData>(versionDataKey)
        if (hasUpdate && versionData) showUpdateToast(versionData)
      })
      .catch((error) => console.error(error))

    // Legacy: `?error=` (e.g. a failed OIDC link) becomes a toast and is dropped from the URL.
    const { error } = router.state.location.search as { error?: string }
    if (error) {
      toast.error(error)
      void router.navigate({ to: router.state.location.pathname, replace: true })
    }
  }, [router])

  return (
    <div className="text-white max-h-screen h-screen overflow-hidden bg-bg">
      <Appbar />

      {isShowingSideRail && <SideRail className="hidden md:block" />}
      {/* Legacy re-keyed #app-content on language change so every page re-renders its strings. */}
      <div id="app-content" key={currentLang} className={`h-full ${isShowingSideRail ? 'has-siderail' : ''}`}>
        <Outlet />
      </div>

      <MediaPlayerContainer />

      <GlobalModals />
      <Confirm />
      <Reader />
    </div>
  )
}

/** Legacy `layouts/default.vue`: the app shell of every signed-in page, and the only place the socket connects. */
export function DefaultLayout() {
  return (
    <SocketProvider>
      <Layout />
    </SocketProvider>
  )
}
