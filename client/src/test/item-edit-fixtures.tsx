import { act } from '@testing-library/react'
import { http, HttpResponse } from 'msw/http'
import type { BookLibraryItem, LibraryItem, PodcastLibraryItem } from '@/api/types/library-item'
import type { User } from '@/api/types/user'
import { EditModal } from '@/components/modals/item/EditModal'
import { SocketProvider } from '@/lib/socket'
import { useUiStore, type EditItemTab } from '@/stores/ui'
import { makeLibrary, makeUser, signIn, useAppHandlers } from './app'
import { sockets } from './fake-socket'
import { apiPath, server } from './msw'
import { renderWithProviders } from './render'

/** Fixtures and a harness for the item edit modal tests (Task 6). */

const itemBase = { ino: '1', libraryId: 'lib1', folderId: 'f1', path: '/books/x', relPath: 'x', isFile: false, mtimeMs: 0, ctimeMs: 0, birthtimeMs: 0, addedAt: 0, updatedAt: 1, isMissing: false, isInvalid: false }

export function makeBook(id = 'li1', overrides: Partial<BookLibraryItem['media']['metadata']> = {}, extra: Record<string, unknown> = {}): BookLibraryItem {
  return {
    ...itemBase,
    id,
    mediaType: 'book',
    media: {
      id: `b-${id}`,
      libraryItemId: id,
      coverPath: null,
      tags: ['Tag1'],
      metadata: { title: `Book ${id}`, subtitle: null, authors: [{ id: 'a1', name: 'Author A' }], narrators: ['Narrator N'], series: [], genres: ['Fantasy'], publishedYear: '2001', publishedDate: null, publisher: null, description: null, isbn: null, asin: null, language: null, explicit: false, abridged: false, authorName: 'Author A', ...overrides },
      chapters: [],
      tracks: [{ index: 1 }]
    } as BookLibraryItem['media'],
    libraryFiles: [],
    ...extra
  }
}

export function makePodcast(id = 'pod1', media: Partial<PodcastLibraryItem['media']> = {}): PodcastLibraryItem {
  return {
    ...itemBase,
    id,
    mediaType: 'podcast',
    media: {
      id: `p-${id}`,
      libraryItemId: id,
      coverPath: null,
      tags: [],
      metadata: { title: 'Pod Show', author: 'Host', description: '', releaseDate: '', genres: [], feedUrl: 'https://example.com/feed.xml', imageUrl: null, itunesPageUrl: null, itunesId: null, itunesArtistId: null, explicit: false, language: null, type: 'episodic' },
      episodes: [],
      autoDownloadEpisodes: false,
      autoDownloadSchedule: '0 * * * *',
      lastEpisodeCheck: new Date(2026, 0, 2, 3, 4).valueOf(),
      maxEpisodesToKeep: 0,
      maxNewEpisodesToDownload: 3,
      ...media
    },
    libraryFiles: []
  }
}

export interface Recorded {
  method: string
  path: string
  search: string
  body: unknown
  headers: Headers
}

/** Records every non-GET item edit request (and the GETs named in `gets`), answering `{ updated: true }` unless overridden. */
export function recordRequests(responses: Record<string, unknown> = {}): Recorded[] {
  const calls: Recorded[] = []
  const handle = async ({ request }: { request: Request }) => {
    const url = new URL(request.url)
    const type = request.headers.get('content-type') ?? ''
    const body = type.includes('json') ? await request.json() : type.includes('multipart') ? await request.formData() : undefined
    calls.push({ method: request.method, path: url.pathname.replace(apiPath(''), ''), search: url.search, body, headers: request.headers })
    const key = `${request.method} ${url.pathname.replace(apiPath(''), '')}`
    return HttpResponse.json((responses[key] ?? { updated: true }) as Record<string, unknown>)
  }
  server.use(http.patch(apiPath('/api/*'), handle), http.post(apiPath('/api/*'), handle), http.delete(apiPath('/api/*'), handle))
  return calls
}

export interface SetupOptions {
  item?: LibraryItem
  items?: LibraryItem[]
  user?: User
  tab?: EditItemTab
  bookshelfBookIds?: string[]
  providers?: { books?: { value: string; text: string }[]; booksCovers?: { value: string; text: string }[]; podcasts?: { value: string; text: string }[] }
}

/** Signs in, serves the items and the app's data, renders the modal in a socket provider and opens it. */
export function setupEditModal(opts: SetupOptions = {}) {
  const item = opts.item ?? makeBook()
  const items = [item, ...(opts.items ?? [])]
  signIn(opts.user ?? makeUser('root'))
  useAppHandlers([makeLibrary('lib1', { provider: 'audible' })])
  const itemGets: string[] = []
  server.use(
    http.get(apiPath('/api/items/:id'), ({ params, request }) => {
      itemGets.push(`${params.id as string}${new URL(request.url).search}`)
      const found = items.find((i) => i.id === params.id)
      return found ? HttpResponse.json(found) : new HttpResponse('Not found', { status: 404 })
    }),
    http.get(apiPath('/api/search/providers'), () => HttpResponse.json({ providers: { books: [{ value: 'google', text: 'Google Books' }], booksCovers: [{ value: 'google', text: 'Google Books' }], podcasts: [{ value: 'itunes', text: 'iTunes' }], ...opts.providers } }))
  )
  if (opts.bookshelfBookIds) useUiStore.setState({ bookshelfBookIds: opts.bookshelfBookIds })
  const r = renderWithProviders(
    <SocketProvider>
      <EditModal />
    </SocketProvider>
  )
  act(() => useUiStore.getState().openGlobalModal({ kind: 'editItem', libraryItem: item, tab: opts.tab }))
  // The router mounts the element after its first load, so the provider's socket is the newest one by then.
  const socket = () => {
    const s = sockets.at(-1)
    if (!s) throw new Error('no socket')
    return s
  }
  return { ...r, item, itemGets, socket }
}
