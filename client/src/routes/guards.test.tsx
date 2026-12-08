import { screen, waitFor } from '@testing-library/react'
import { describe, expect, test, vi } from 'vitest'
import { makeLibrary, renderApp, signIn, useAppHandlers } from '@/test/app'
import { fakeSocketModule } from '@/test/fake-socket'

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
    const { router, container } = renderApp('/item/abc?x=1', { basepath })
    await waitFor(() => expect(container.querySelector('[data-page-stub="item/_id/index"]')).toBeInTheDocument())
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
