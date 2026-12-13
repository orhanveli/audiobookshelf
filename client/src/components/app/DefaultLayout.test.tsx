import { screen, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw/http'
import { expect, test, vi } from 'vitest'
import { CLIENT_VERSION } from '@/config'
import { renderApp, signIn, useAppHandlers } from '@/test/app'
import { fakeSocketModule } from '@/test/fake-socket'
import { useUiStore } from '@/stores/ui'
import { server } from '@/test/msw'

vi.mock('socket.io-client', () => fakeSocketModule())

test('?error= shows one toast under StrictMode and is dropped from the URL', async () => {
  useAppHandlers()
  signIn()
  const { router } = renderApp('/library/lib1/narrators?error=boom', { strict: true })
  await waitFor(() => expect(router.state.location.href).toBe('/library/lib1/narrators'))
  expect(await screen.findByText('boom')).toBeInTheDocument()
  // A second toast would come from StrictMode's second mount effect.
  await new Promise((r) => setTimeout(r, 50))
  expect(screen.getAllByText('boom')).toHaveLength(1)
})

test('an available update shows one toast under StrictMode', async () => {
  useAppHandlers()
  server.use(
    http.get('https://api.github.com/repos/advplyr/audiobookshelf/releases', () =>
      HttpResponse.json([
        { tag_name: 'v99.0.0', published_at: '2026-01-02T00:00:00Z', body: '' },
        { tag_name: `v${CLIENT_VERSION}`, published_at: '2026-01-01T00:00:00Z', body: '' }
      ])
    )
  )
  signIn()
  renderApp('/library/lib1/narrators', { strict: true })
  expect(await screen.findByText(/Check release notes for v99\.0\.0/)).toBeInTheDocument()
  await new Promise((r) => setTimeout(r, 50))
  expect(screen.getAllByText(/Check release notes for v99\.0\.0/)).toHaveLength(1)
})

test('a route change clears the batch selection only once the new route has loaded (legacy `$route` watcher after `asyncData`)', async () => {
  useAppHandlers()
  signIn()
  const { router } = renderApp('/library/lib1/narrators')
  await waitFor(() => expect(router.state.resolvedLocation?.href).toBe('/library/lib1/narrators'))
  useUiStore.setState({ selectedMediaItems: [{ id: 'li1', mediaType: 'book' }] })
  const clearedWhileResolvedAt: (string | undefined)[] = []
  const unsubscribe = useUiStore.subscribe((s, prev) => {
    if (prev.selectedMediaItems.length && !s.selectedMediaItems.length) clearedWhileResolvedAt.push(router.state.resolvedLocation?.href)
  })
  await router.navigate({ to: '/library/lib1/authors' } as never)
  await waitFor(() => expect(clearedWhileResolvedAt).toEqual(['/library/lib1/authors']))
  unsubscribe()
})
