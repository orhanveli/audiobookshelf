import { screen, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw/http'
import { beforeEach, describe, expect, test, vi } from 'vitest'
import { routerBasePath } from '@/config'
import { useUserSettings } from '@/stores/user-settings'
import { makeLibrary, makeUser, renderApp, signIn, useAppHandlers } from '@/test/app'
import { fakeSocketModule } from '@/test/fake-socket'
import { server } from '@/test/msw'

vi.mock('socket.io-client', () => fakeSocketModule())
// Only the route guards are under test: stand-in pages
vi.mock('@/pages/library/$library/index', () => ({ Page: () => <p>home page</p> }))
vi.mock('@/pages/library/$library/bookshelf/$id', () => ({ Page: () => <p>bookshelf page</p> }))
vi.mock('@/pages/library/$library/series/$id', () => ({ Page: () => <p>series page</p> }))
vi.mock('@/pages/library/$library/narrators', () => ({ Page: () => <p>narrators page</p> }))
vi.mock('@/pages/library/$library/stats', () => ({ Page: () => <p>stats page</p> }))
vi.mock('@/pages/oops', () => ({ Page: () => <p>oops page</p> }))
vi.mock('@/pages/index', () => ({ Page: () => <p>root page</p> }))

const pathOf = (router: { state: { location: { href: string } } }) => router.state.location.href

beforeEach(() => {
  useAppHandlers([makeLibrary('lib1'), makeLibrary('pod1', { mediaType: 'podcast' })])
})

describe('bookshelf route guards', () => {
  test('the bookshelf query sets the library sort and filter settings', async () => {
    signIn()
    renderApp('/library/lib1/bookshelf?filter=genres.U2NpIEZp&sort=addedAt&desc=1')
    expect(await screen.findByText('bookshelf page')).toBeInTheDocument()
    expect(useUserSettings.getState().settings).toMatchObject({ filterBy: 'genres.U2NpIEZp', orderBy: 'addedAt', orderDesc: true })
  })

  test('on the series tab the query sets the series settings', async () => {
    signIn()
    useUserSettings.setState({ settings: { ...useUserSettings.getState().settings, seriesSortDesc: true } })
    renderApp('/library/lib1/bookshelf/series?sort=numBooks&desc=0')
    expect(await screen.findByText('bookshelf page')).toBeInTheDocument()
    expect(useUserSettings.getState().settings).toMatchObject({ seriesSortBy: 'numBooks', seriesSortDesc: false })
  })

  test.each(['bookshelf/series', 'bookshelf/collections', 'bookshelf/authors', 'narrators', 'series/se1'])('a podcast library on %s goes to the library home', async (page) => {
    signIn(makeUser(), 'pod1')
    const { router } = renderApp(`/library/pod1/${page}`)
    expect(await screen.findByText('home page')).toBeInTheDocument()
    expect(pathOf(router)).toBe('/library/pod1')
  })

  test('a podcast library keeps its bookshelf and playlists tabs', async () => {
    signIn(makeUser(), 'pod1')
    renderApp('/library/pod1/bookshelf/playlists')
    expect(await screen.findByText('bookshelf page')).toBeInTheDocument()
  })

  test('an unknown series goes to oops', async () => {
    signIn()
    server.use(http.get(routerBasePath + '/api/libraries/lib1/series/:id', () => new HttpResponse('Not found', { status: 404 })))
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const { router } = renderApp('/library/lib1/series/nope')
    expect(await screen.findByText('oops page')).toBeInTheDocument()
    expect(decodeURIComponent(pathOf(router))).toContain('/oops?message=Series not found')
  })

  test('a series that exists renders its page', async () => {
    signIn()
    const loaded = vi.fn()
    server.use(
      http.get(routerBasePath + '/api/libraries/lib1/series/:id', ({ request }) => {
        loaded(new URL(request.url).search)
        return HttpResponse.json({ id: 'se1', name: 'Discworld' })
      })
    )
    renderApp('/library/lib1/series/se1')
    expect(await screen.findByText('series page')).toBeInTheDocument()
    expect(loaded).toHaveBeenCalledWith('?include=progress,rssfeed')
  })

  test('the series is loaded once per visit, not again when the bookshelf rewrites the query (stay)', async () => {
    signIn()
    const loaded = vi.fn()
    server.use(
      http.get(routerBasePath + '/api/libraries/lib1/series/:id', () => {
        loaded()
        return HttpResponse.json({ id: 'se1', name: 'Discworld' })
      })
    )
    const { router, history } = renderApp('/library/lib1/series/se1')
    expect(await screen.findByText('series page')).toBeInTheDocument()
    // What LazyBookshelf's replaceState does on mount and after a query-changing settings change
    history.replace(routerBasePath + '/library/lib1/series/se1?filter=series.c2Ux')
    await waitFor(() => expect(router.state.location.search).toEqual({ filter: 'series.c2Ux' }))
    await waitFor(() => expect(router.state.status).toBe('idle'))
    expect(loaded).toHaveBeenCalledTimes(1)
  })

  test('stats are for admins: a user goes to /', async () => {
    signIn(makeUser('user'))
    const { router } = renderApp('/library/lib1/stats')
    await waitFor(() => expect(pathOf(router)).not.toContain('/stats'))
    expect(screen.queryByText('stats page')).toBeNull()
  })

  test('stats render for an admin', async () => {
    signIn(makeUser('admin'))
    renderApp('/library/lib1/stats')
    expect(await screen.findByText('stats page')).toBeInTheDocument()
  })
})
