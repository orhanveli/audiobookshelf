import { createMemoryHistory, RouterProvider, type RouterHistory } from '@tanstack/react-router'
import { QueryClientProvider } from '@tanstack/react-query'
import { render } from '@testing-library/react'
import { http, HttpResponse } from 'msw/http'
import { StrictMode } from 'react'
import { vi } from 'vitest'
import { queryClient } from '@/api/query-client'
import type { Library } from '@/api/types/library'
import type { ServerSettings } from '@/api/types/server-settings'
import type { User, UserType } from '@/api/types/user'
import { routerBasePath } from '@/config'
import { createAppRouter } from '@/router'
import { useLibraryStore } from '@/stores/library'
import { useSession } from '@/stores/session'
import { server } from './msw'

export function makeUser(type: UserType = 'root', overrides: Partial<User> = {}): User {
  const all = type === 'root' || type === 'admin'
  return {
    id: `${type}-id`,
    username: type,
    email: null,
    type,
    mediaProgress: [],
    seriesHideFromContinueListening: [],
    bookmarks: [],
    isActive: true,
    isLocked: false,
    lastSeen: null,
    createdAt: 0,
    permissions: { download: true, update: all, delete: all, upload: all, accessAllLibraries: true, accessAllTags: true, accessExplicitContent: true },
    librariesAccessible: [],
    itemTagsSelected: [],
    hasOpenIDLink: false,
    ...overrides
  }
}

export function makeLibrary(id: string, overrides: Partial<Library> = {}): Library {
  return { id, name: `Library ${id}`, folders: [], displayOrder: 1, icon: 'database', mediaType: 'book', provider: 'google', settings: { coverAspectRatio: 1 } as Library['settings'], lastScan: null, lastScanVersion: null, createdAt: 0, lastUpdate: 0, ...overrides }
}

export const serverSettings = { dateFormat: 'MM/dd/yyyy', timeFormat: 'HH:mm', language: 'en-us', chromecastEnabled: false } as unknown as ServerSettings

/** Logs `user` in the stores as `/login` would (token, user, current library). */
export function signIn(user: User = makeUser(), currentLibraryId: string | null = 'lib1') {
  useSession.setState({ user, accessToken: 'token1', serverSettings, source: 'docker' })
  localStorage.setItem('token', 'token1')
  useLibraryStore.setState({ currentLibraryId })
}

/** MSW handlers for what DefaultLayout and the login page load on mount; returns spies on the library requests. */
export function useAppHandlers(libraries: Library[] = [makeLibrary('lib1')]) {
  const library = vi.fn((id: string) => {
    const lib = libraries.find((l) => l.id === id)
    return lib ? HttpResponse.json({ library: lib, filterdata: { authors: [], genres: [], tags: [], series: [], narrators: [], languages: [], publishers: [], publishedDecades: [] }, issues: 0, numUserPlaylists: 0 }) : new HttpResponse('Not found', { status: 404 })
  })
  server.use(
    http.get(routerBasePath + '/api/libraries', () => HttpResponse.json({ libraries })),
    http.get(routerBasePath + '/api/libraries/:id', ({ params }) => library(params.id as string)),
    http.get(routerBasePath + '/api/tasks', () => HttpResponse.json({ tasks: [] })),
    http.get('https://api.github.com/repos/advplyr/audiobookshelf/releases', () => HttpResponse.json([])),
    http.get(routerBasePath + '/status', () => HttpResponse.json({ isInit: true, language: 'en-us', authMethods: ['local'], authFormData: {} }))
  )
  return { library }
}

/** Renders the whole app (route tree, layouts, pages) at `path` on an in-memory history; `strict` wraps it in `<StrictMode>` like `main.tsx`. */
export function renderApp(path: string, opts: { basepath?: string; history?: RouterHistory; strict?: boolean } = {}) {
  const basepath = opts.basepath ?? routerBasePath
  const history = opts.history ?? createMemoryHistory({ initialEntries: [basepath + path] })
  const router = createAppRouter(basepath, history)
  const app = (
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  )
  const result = render(opts.strict ? <StrictMode>{app}</StrictMode> : app)
  return { ...result, router, history }
}
