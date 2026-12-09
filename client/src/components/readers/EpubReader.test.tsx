import { act, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw/http'
import { createRef } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { usePlayerStore } from '@/stores/player'
import { useSession } from '@/stores/session'
import { apiPath, server } from '@/test/msw'
import { renderWithProviders } from '@/test/render'
import { EpubReader } from './EpubReader'
import type { ReaderHandle } from './Reader'
import { ebookItem, userWithLocation } from './reader-fixtures'

type Handler = (...args: unknown[]) => void
const h = vi.hoisted(() => {
  const state = {
    handlers: {} as Record<string, Handler>,
    url: '' as unknown,
    options: {} as { requestMethod?: (url: string) => Promise<unknown> },
    renditionOptions: {} as Record<string, unknown>,
    rendition: null as unknown as Record<string, ReturnType<typeof vi.fn> | object>,
    book: null as unknown as Record<string, unknown>
  }
  return state
})

vi.mock('epubjs', () => ({
  default: vi.fn((url: unknown, options: typeof h.options) => {
    h.url = url
    h.options = options
    h.handlers = {}
    h.rendition = {
      manager: {},
      on: vi.fn((event: string, fn: Handler) => (h.handlers[event] = fn)),
      display: vi.fn(() => Promise.resolve()),
      next: vi.fn(),
      prev: vi.fn(),
      resize: vi.fn(),
      spread: vi.fn(),
      getContents: () => [],
      themes: { fontSize: vi.fn(), font: vi.fn() }
    }
    h.book = {
      ready: Promise.resolve(),
      renderTo: vi.fn((_el: unknown, opts: Record<string, unknown>) => {
        h.renditionOptions = opts
        return h.rendition
      }),
      locations: { start: 'START', load: vi.fn(), generate: vi.fn(() => Promise.resolve([])), save: () => '["epubcfi(/6/2)"]', percentageFromCfi: () => 0 },
      navigation: { toc: [] },
      packaging: {},
      package: { metadata: {} },
      spine: { spineItems: [] },
      load: vi.fn(),
      destroy: vi.fn()
    }
    return h.book
  })
}))

function patches() {
  const bodies: unknown[] = []
  server.use(
    http.patch(apiPath('/api/me/progress/li1'), async ({ request }) => {
      bodies.push(await request.json())
      return HttpResponse.json({})
    })
  )
  return bodies
}

const relocate = (startCfi: string, endPercentage: number) => act(() => h.handlers.relocated({ start: { cfi: startCfi }, end: { percentage: endPercentage }, atStart: false, atEnd: false }))

async function renderEpub(opts: { keepProgress?: boolean; location?: string | null; fileId?: string | null } = {}) {
  useSession.setState({ user: userWithLocation(opts.location ?? null), accessToken: 'tok' })
  const ref = createRef<ReaderHandle>()
  renderWithProviders(<EpubReader ref={ref} libraryItem={ebookItem('epub')} playerOpen={false} keepProgress={opts.keepProgress ?? true} fileId={opts.fileId ?? null} />)
  await waitFor(() => expect(h.handlers.relocated).toBeDefined())
  return ref
}

describe('EpubReader', () => {
  it('relocated sends PATCH /api/me/progress/:id with the start cfi and end percentage', async () => {
    const bodies = patches()
    await renderEpub()
    relocate('epubcfi(/6/8)', 0.42)
    await waitFor(() => expect(bodies).toEqual([{ ebookLocation: 'epubcfi(/6/8)', ebookProgress: 0.42 }]))
    relocate('epubcfi(/6/2)', 0)
    await waitFor(() => expect(bodies[1]).toEqual({ ebookLocation: 'epubcfi(/6/2)' }))
  })

  it('does not write progress for the location already saved', async () => {
    const bodies = patches()
    await renderEpub({ location: 'epubcfi(/6/8)' })
    relocate('epubcfi(/6/8)', 0.42)
    await new Promise((r) => setTimeout(r, 50))
    expect(bodies).toEqual([])
  })

  it('keepProgress false never writes progress', async () => {
    const bodies = patches()
    await renderEpub({ keepProgress: false, location: 'epubcfi(/6/8)' })
    expect(h.rendition.display).toHaveBeenCalledWith('START')
    relocate('epubcfi(/6/10)', 0.5)
    await new Promise((r) => setTimeout(r, 50))
    expect(bodies).toEqual([])
  })

  it('resumes only from a saved location that is an epub cfi', async () => {
    await renderEpub({ location: 'epubcfi(/6/8)' })
    expect(h.rendition.display).toHaveBeenCalledWith('epubcfi(/6/8)')
  })

  it('ignores a saved page number and starts at the beginning', async () => {
    await renderEpub({ location: '12' })
    expect(h.rendition.display).toHaveBeenCalledWith('START')
  })

  it('fetches the epub with the Authorization header through apiFetch, never a token in the URL', async () => {
    let auth: string | null = null
    let url = ''
    server.use(
      http.get(apiPath('/api/items/li1/ebook/sup1'), ({ request }) => {
        auth = request.headers.get('authorization')
        url = request.url
        return HttpResponse.arrayBuffer(new Uint8Array([1, 2, 3]).buffer)
      })
    )
    await renderEpub({ fileId: 'sup1' })
    expect(h.url).toBe('/api/items/li1/ebook/sup1')
    const data = (await h.options.requestMethod!(h.url as string)) as ArrayBuffer
    expect(new Uint8Array(data)).toEqual(new Uint8Array([1, 2, 3]))
    expect(auth).toBe('Bearer tok')
    expect(url).not.toContain('token')
  })

  it('caches generated locations in localStorage ebookLocations-<itemId>', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    await renderEpub()
    await waitFor(() => expect(JSON.parse(localStorage.getItem('ebookLocations-li1')!).locations).toBe('["epubcfi(/6/2)"]'))
  })

  it('passes allowScriptedContent false and paginated flow to the rendition', async () => {
    await renderEpub()
    expect(h.renditionOptions).toMatchObject({ allowScriptedContent: false, flow: 'paginated', manager: 'continuous', spread: 'auto', snap: true })
  })

  it('next and prev page the rendition', async () => {
    const ref = await renderEpub()
    ref.current!.next()
    ref.current!.prev()
    expect(h.rendition.next).toHaveBeenCalledTimes(1)
    expect(h.rendition.prev).toHaveBeenCalledTimes(1)
  })
})

describe('EpubReader resize', () => {
  it('resizes the rendition when the player opens, not on mount', async () => {
    useSession.setState({ user: userWithLocation(null), accessToken: 'tok' })
    function Harness() {
      const playerOpen = usePlayerStore((s) => !!s.streamLibraryItem)
      return <EpubReader libraryItem={ebookItem('epub')} keepProgress fileId={null} playerOpen={playerOpen} />
    }
    renderWithProviders(<Harness />)
    await waitFor(() => expect(h.handlers.relocated).toBeDefined())
    expect(h.rendition.resize).not.toHaveBeenCalled()
    act(() => usePlayerStore.setState({ streamLibraryItem: ebookItem('epub') }))
    await waitFor(() => expect(h.rendition.resize).toHaveBeenCalledTimes(1))
  })
})
