import { screen, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw/http'
import { describe, expect, test, vi } from 'vitest'
import { routerBasePath } from '@/config'
import { makeLibrary, renderApp, signIn, useAppHandlers } from '@/test/app'
import { fakeSocketModule } from '@/test/fake-socket'
import { server } from '@/test/msw'

vi.mock('socket.io-client', () => fakeSocketModule())

// Legacy `middleware/authenticated.js`: `redirect=${encodeURIComponent(route.fullPath)}`, none for `index` and `batch`.
describe.each([
  ['default base path', '/audiobookshelf'],
  ["ROUTER_BASE_PATH=''", '']
])('route guards (%s)', (_name, basepath) => {
  test('without a session a deep link bounces to /login with the encoded path and query', async () => {
    useAppHandlers()
    const { router } = renderApp('/item/abc?x=1', { basepath })
    await waitFor(() => expect(router.state.location.pathname).toBe('/login'))
    expect(router.state.location.searchStr).toBe('?redirect=%2Fitem%2Fabc%3Fx%3D1')
    expect(router.history.location.pathname).toBe(`${basepath}/login`)
  })

  test.each(['/', '/batch'])('without a session %s goes to /login without redirect', async (path) => {
    useAppHandlers()
    const { router } = renderApp(path, { basepath })
    await waitFor(() => expect(router.state.location.pathname).toBe('/login'))
    expect(router.state.location.searchStr).toBe('')
  })

  test('with a session the page renders inside the app layout', async () => {
    useAppHandlers()
    signIn()
    // The item page (Task 5) loads its item in the route (API URLs use the build-time base path).
    server.use(http.get(`${routerBasePath}/api/items/abc`, () => HttpResponse.json({ id: 'abc', libraryId: 'lib1', mediaType: 'book', isMissing: false, isInvalid: false, media: { id: 'b1', tags: [], metadata: { title: 'Deep Link Book', authors: [], series: [] } } })))
    const { router } = renderApp('/item/abc?x=1', { basepath })
    // Boot, item fetch and library load take longer than the default 1 s under a parallel run.
    expect(await screen.findByRole('heading', { name: 'Deep Link Book' }, { timeout: 5000 })).toBeInTheDocument()
    expect(router.state.location.href).toBe('/item/abc?x=1')
    expect(screen.getByRole('toolbar', { name: 'Appbar' })).toBeInTheDocument()
  })
})

test('a library page runs ensureLibrary once, from the library layout route', async () => {
  const { library } = useAppHandlers([makeLibrary('lib1')])
  signIn()
  const { container } = renderApp('/library/lib1/bookshelf/series?filter=all')
  await waitFor(() => expect(container.querySelector('[data-page-stub="library/_library/bookshelf/_id"]')).toBeInTheDocument())
  expect(library).toHaveBeenCalledTimes(1)
  expect(library).toHaveBeenCalledWith('lib1')
})

test('an unknown library goes to the oops page with the legacy message', async () => {
  useAppHandlers([makeLibrary('lib1')])
  signIn()
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const { router } = renderApp('/library/nope/narrators')
  await waitFor(() => expect(router.state.location.pathname).toBe('/oops'))
  expect(await screen.findByText('Oops... Library not found')).toBeInTheDocument()
})

test('/ goes to the current library', async () => {
  useAppHandlers()
  signIn()
  const { router } = renderApp('/')
  await waitFor(() => expect(router.state.location.pathname).toBe('/library/lib1'))
})
