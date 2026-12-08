import { Link, useParams, useSearch } from '@tanstack/react-router'
import { useState, type ReactNode } from 'react'
import { useCurrentLibrary, useLibrary } from '@/api/libraries'
import { CLIENT_VERSION } from '@/config'
import { useStrings } from '@/lib/i18n'
import { isAdminOrUp } from '@/lib/permissions'
import { useRouteName } from '@/lib/route-name'
import { useVersionData } from '@/lib/version-check'
import { useLibraryStore } from '@/stores/library'
import { usePlayerStore } from '@/stores/player'
import { useSession } from '@/stores/session'
import { ViewModal as ChangelogViewModal } from '../modals/changelog/ViewModal'
import './SideRail.css'

function RailLink({ to, search, active, icon, label, labelClass = 'pt-1.5', textClass = 'text-white/80', hoverClass = 'hover:bg-primary', bgClass, fontSize = '0.9rem', children }: { to: string; search?: Record<string, string>; active: boolean; icon: ReactNode; label: string; labelClass?: string; textClass?: string; hoverClass?: string; bgClass?: string; fontSize?: string; children?: ReactNode }) {
  return (
    <Link to={to} search={search} className={`w-full h-20 flex flex-col items-center justify-center ${textClass} border-b border-primary/70 ${hoverClass} cursor-pointer relative ${bgClass ?? (active ? 'bg-primary/80' : 'bg-bg/60')}`}>
      {icon}

      <p className={`${labelClass} text-center leading-4`} style={{ fontSize }}>
        {label}
      </p>

      <div className="h-full w-0.5 bg-yellow-400 absolute top-0 left-0" style={active ? undefined : { display: 'none' }} />
      {children}
    </Link>
  )
}

/** Legacy `app/SideRail.vue` (shown from md up by DefaultLayout). */
export function SideRail({ className }: { className?: string }) {
  const strings = useStrings()
  const routeName = useRouteName()
  const paramId = useParams({ strict: false, select: (p: { id?: string }) => p.id || '' })
  const filter = useSearch({ strict: false, select: (s: { filter?: string }) => s.filter })
  const currentLibraryId = useLibraryStore((s) => s.currentLibraryId)
  const mediaType = useCurrentLibrary()?.mediaType
  const libraryData = useLibrary(currentLibraryId).data
  const userIsAdminOrUp = useSession((s) => isAdminOrUp(s.user))
  const source = useSession((s) => s.source)
  const streaming = usePlayerStore((s) => !!s.streamLibraryItem)
  const versionData = useVersionData().data
  const [showChangelogModal, setShowChangelogModal] = useState(false)

  const isBookLibrary = mediaType === 'book'
  const isPodcastLibrary = mediaType === 'podcast'
  const libraryBookshelfPage = routeName === 'library-library-bookshelf-id'
  const showingIssues = libraryBookshelfPage && filter === 'issues'
  const numIssues = libraryData?.issues || 0
  const base = `/library/${currentLibraryId}`

  return (
    <div role="toolbar" aria-orientation="vertical" aria-label="Library Sidebar" className={`w-20 bg-bg h-full fixed left-0 box-shadow-side z-50 ${className ?? ''}`} style={{ minWidth: '80px', top: '64px' }}>
      {/* ugly little workaround to cover up the shadow overlapping the bookshelf toolbar */}
      {routeName.startsWith('library') && <div className="absolute top-0 -right-4 w-4 bg-bg h-10 pointer-events-none" />}

      <div id="siderail-buttons-container" role="navigation" aria-label="Library Navigation" className={`w-full overflow-y-auto overflow-x-hidden ${streaming ? 'player-open' : ''}`}>
        <RailLink to={base} active={routeName === 'library-library'} textClass="text-white" icon={<span className="material-symbols text-2xl">home</span>} label={strings.ButtonHome} />

        {isPodcastLibrary && <RailLink to={`${base}/podcast/latest`} active={routeName === 'library-library-podcast-latest'} textClass="text-white" labelClass="pt-1" icon={<span className="material-symbols text-2xl">&#xe241;</span>} label={strings.ButtonLatest} />}

        <RailLink to={`${base}/bookshelf`} active={libraryBookshelfPage && paramId === '' && !showingIssues} textClass="text-white" icon={<span className="material-symbols text-2xl">import_contacts</span>} label={strings.ButtonLibrary} />

        {isBookLibrary && <RailLink to={`${base}/bookshelf/series`} active={routeName === 'library-library-series-id' || paramId === 'series'} icon={<span className="material-symbols text-2xl">view_column</span>} label={strings.ButtonSeries} />}

        {isBookLibrary && <RailLink to={`${base}/bookshelf/collections`} active={paramId === 'collections'} icon={<span className="material-symbols text-2xl">&#xe431;</span>} label={strings.ButtonCollections} />}

        {(libraryData?.numUserPlaylists ?? 0) > 0 && <RailLink to={`${base}/bookshelf/playlists`} active={paramId === 'playlists'} labelClass="pt-0.5" icon={<span className="material-symbols text-2.5xl">&#xe03d;</span>} label={strings.ButtonPlaylists} />}

        {isBookLibrary && <RailLink to={`${base}/bookshelf/authors`} active={libraryBookshelfPage && paramId === 'authors'} labelClass="pt-1" icon={<span className="material-symbols text-2xl">groups</span>} label={strings.ButtonAuthors} />}

        {isBookLibrary && <RailLink to={`${base}/narrators`} active={routeName === 'library-library-narrators'} labelClass="pt-1" icon={<span className="material-symbols text-2xl">&#xe91f;</span>} label={strings.LabelNarrators} />}

        {isBookLibrary && userIsAdminOrUp && <RailLink to={`${base}/stats`} active={routeName === 'library-library-stats'} labelClass="pt-1" icon={<span className="material-symbols text-2xl">&#xf190;</span>} label={strings.ButtonStats} />}

        {isPodcastLibrary && userIsAdminOrUp && <RailLink to={`${base}/podcast/search`} active={routeName === 'library-library-podcast-search'} icon={<span className="abs-icons icon-podcast text-xl"></span>} label={strings.ButtonAdd} />}

        {isPodcastLibrary && userIsAdminOrUp && <RailLink to={`${base}/podcast/download-queue`} active={routeName === 'library-library-podcast-download-queue'} icon={<span className="material-symbols text-2xl">&#xf090;</span>} label={strings.ButtonDownloadQueue} />}

        {numIssues > 0 && (
          <RailLink to={`${base}/bookshelf`} search={{ filter: 'issues' }} active={showingIssues} hoverClass="hover:bg-error/40" bgClass={showingIssues ? 'bg-error/40' : 'bg-error/20'} fontSize="1rem" icon={<span className="material-symbols text-2xl">warning</span>} label={strings.ButtonIssues}>
            <div className="absolute top-1 right-1 w-4 h-4 rounded-full bg-white/30 flex items-center justify-center">
              <p className="text-xs font-mono pb-0.5">{numIssues}</p>
            </div>
          </RailLink>
        )}
      </div>

      <div className="w-full h-12 px-1 py-2 border-t border-black/20 bg-bg absolute left-0" style={{ bottom: streaming ? '224px' : '65px' }}>
        <p className="underline font-mono text-xs text-center text-gray-300 leading-3 mb-1 cursor-pointer" onClick={() => setShowChangelogModal(true)}>
          v{CLIENT_VERSION}
        </p>
        {versionData?.hasUpdate ? (
          <a href={versionData.githubTagUrl} target="_blank" className="text-warning text-xxs text-center block leading-3">
            Update
          </a>
        ) : (
          <p className="text-xxs text-gray-400 leading-3 text-center italic">{source}</p>
        )}
      </div>

      <ChangelogViewModal open={showChangelogModal} onOpenChange={setShowChangelogModal} versionData={versionData} />
    </div>
  )
}
