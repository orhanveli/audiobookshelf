import { screen, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw/http'
import { beforeEach, describe, expect, test, vi } from 'vitest'
import { makeLibrary, makeUser, renderApp, signIn, useAppHandlers } from '@/test/app'
import { fakeSocketModule } from '@/test/fake-socket'
import { apiPath, server } from '@/test/msw'

vi.mock('socket.io-client', () => fakeSocketModule())

const audioFile = { ino: 'a', index: 1, metadata: { filename: 'one.mp3', size: 1 }, duration: 10, exclude: false }
const book = (extra: object = {}, media: object = {}) => ({ id: 'li1', libraryId: 'lib1', mediaType: 'book', isFile: false, relPath: 'b', media: { duration: 10, metadata: { title: 'Tool Book', authors: [] }, chapters: [], audioFiles: [audioFile], tracks: [], ...media }, ...extra })

function serveItem(body: object | null) {
  const get = vi.fn(({ request }: { request: Request }) => (body ? HttpResponse.json({ ...body, query: new URL(request.url).search }) : new HttpResponse('Not found', { status: 404 })))
  server.use(
    http.get(apiPath('/api/items/li1'), get),
    http.get(apiPath('/api/items/li1/metadata-object'), () => HttpResponse.json({}))
  )
  return get
}

beforeEach(() => {
  useAppHandlers([makeLibrary('lib1')])
})

describe('audiobook tool routes (legacy asyncData)', () => {
  test.each(['chapters', 'edit'])('%s: a user who cannot update goes home without loading the item', async (page) => {
    signIn(makeUser('user'))
    const get = serveItem(book())
    const { router } = renderApp(`/audiobook/li1/${page}`)
    await waitFor(() => expect(router.state.location.pathname).toBe('/library/lib1'))
    expect(get).not.toHaveBeenCalled()
  })

  test('manage: a non-admin goes home', async () => {
    signIn(makeUser('user', { permissions: { download: true, update: true, delete: true, upload: true, accessAllLibraries: true, accessAllTags: true, accessExplicitContent: true } }))
    serveItem(book())
    const { router } = renderApp('/audiobook/li1/manage')
    await waitFor(() => expect(router.state.location.pathname).toBe('/library/lib1'))
  })

  test.each([
    ['chapters', null],
    ['chapters', book({ mediaType: 'podcast' })],
    ['edit', book({ isFile: true })],
    ['edit', book({ mediaType: 'podcast' })],
    ['manage', null],
    ['manage', book({ mediaType: 'podcast' })],
    ['manage', book({}, { audioFiles: [] })]
  ])('%s: a missing or unsuitable item goes home', async (page, body) => {
    signIn()
    serveItem(body)
    const { router } = renderApp(`/audiobook/li1/${page}`)
    await waitFor(() => expect(router.state.location.pathname).toBe('/library/lib1'))
  })

  test.each(['chapters', 'edit', 'manage'])('%s: loads the item with ?expanded=1 once and shows the page', async (page) => {
    signIn()
    const get = serveItem(book())
    renderApp(`/audiobook/li1/${page}`)
    await waitFor(() => expect(get).toHaveBeenCalledTimes(1))
    expect(get.mock.calls[0][0].request.url).toMatch(/\/api\/items\/li1\?expanded=1$/)
    await waitFor(() => expect(document.getElementById('page-wrapper')).not.toBeNull())
    expect(get).toHaveBeenCalledTimes(1)
  })

  test('manage: changing ?tool= does not load the item again', async () => {
    signIn()
    const get = serveItem(book())
    const { router } = renderApp('/audiobook/li1/manage')
    expect(await screen.findByRole('button', { name: 'Start Metadata Embed' })).toBeInTheDocument()
    await router.navigate({ to: '/audiobook/$id/manage', params: { id: 'li1' }, search: { tool: 'm4b' } })
    expect(router.state.location.search).toEqual({ tool: 'm4b' })
    // Like Nuxt, a query-only change keeps the page as it is.
    expect(screen.getByRole('button', { name: 'Start Metadata Embed' })).toBeInTheDocument()
    expect(get).toHaveBeenCalledTimes(1)
  })
})
