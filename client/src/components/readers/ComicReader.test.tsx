import { act, screen, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw/http'
import { createRef } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { routerBasePath } from '@/config'
import { useSession } from '@/stores/session'
import { apiPath, server } from '@/test/msw'
import { renderWithProviders } from '@/test/render'
import { ComicReader, orderComicPages } from './ComicReader'
import type { ReaderHandle } from './Reader'
import { ebookItem, userWithLocation } from './reader-fixtures'

const h = vi.hoisted(() => ({ init: null as unknown, opened: null as Blob | null, files: {} as Record<string, unknown> }))

vi.mock('libarchive.js/src/compressed-file.js', () => ({
  CompressedFile: class {
    constructor(
      public name: string,
      private content: string
    ) {}
    extract() {
      return Promise.resolve(new File([this.content], this.name))
    }
  }
}))
vi.mock('libarchive.js/main.js', () => ({
  Archive: {
    init: (options: unknown) => (h.init = options),
    open: (blob: Blob) => {
      h.opened = blob
      return Promise.resolve({ getFilesObject: () => Promise.resolve(h.files) })
    }
  }
}))

describe('orderComicPages', () => {
  it('orders numbers in file names by value', () => {
    expect(orderComicPages(['p10.jpg', 'p2.jpg', 'p1.jpg'])).toEqual(['p1.jpg', 'p2.jpg', 'p10.jpg'])
  })

  it('keeps only images', () => {
    expect(orderComicPages(['p2.webp', 'ComicInfo.xml', 'p1.JPEG', 'notes.txt'])).toEqual(['p1.JPEG', 'p2.webp'])
  })

  it('puts a page before its own variants', () => {
    expect(orderComicPages(['p2.jpg', 'p1.5.jpg', 'p1.jpg'])).toEqual(['p1.jpg', 'p1.5.jpg', 'p2.jpg'])
    expect(orderComicPages(['001-2.jpg', '001 (2).jpg', '001.jpg'])).toEqual(['001.jpg', '001 (2).jpg', '001-2.jpg'])
  })

  it('keeps folders apart whose numbers are equal but written differently', () => {
    expect(orderComicPages(['1/2.jpg', '01/1.jpg', '1/1.jpg', '01/2.jpg'])).toEqual(['01/1.jpg', '01/2.jpg', '1/1.jpg', '1/2.jpg'])
  })

  it('reads one folder after the other, folders in natural order', () => {
    const pages = ['Book/Chapter 10/001.jpg', 'Book/Chapter 2/002.jpg', 'Book/Chapter 1.5/001.jpg', 'Book/Chapter 2/001.jpg', 'Book/Chapter 1/010.jpg', 'Book/Chapter 1/9.jpg']
    expect(orderComicPages(pages)).toEqual(['Book/Chapter 1/9.jpg', 'Book/Chapter 1/010.jpg', 'Book/Chapter 1.5/001.jpg', 'Book/Chapter 2/001.jpg', 'Book/Chapter 2/002.jpg', 'Book/Chapter 10/001.jpg'])
  })
})

describe('ComicReader', () => {
  it('initialises libarchive with the worker under the base path', () => {
    expect(h.init).toEqual({ workerUrl: routerBasePath + '/libarchive/worker-bundle.js' })
  })

  it('extracts the archive fetched with the Authorization header, resumes at the saved page and skips an unchanged page', async () => {
    const { CompressedFile } = await import('libarchive.js/src/compressed-file.js')
    const Ctor = CompressedFile as unknown as new (name: string, content: string) => unknown
    h.files = { 'p10.jpg': new Ctor('p10.jpg', 'c'), sub: { 'p2.jpg': new Ctor('p2.jpg', 'b') }, 'p1.jpg': new Ctor('p1.jpg', 'a') }
    let auth: string | null = null
    server.use(
      http.get(apiPath('/api/items/li1/ebook'), ({ request }) => {
        auth = request.headers.get('authorization')
        return HttpResponse.arrayBuffer(new Uint8Array([9]).buffer)
      })
    )
    const bodies: unknown[] = []
    server.use(
      http.patch(apiPath('/api/me/progress/li1'), async ({ request }) => {
        bodies.push(await request.json())
        return HttpResponse.json({})
      })
    )
    useSession.setState({ user: userWithLocation('2'), accessToken: 'tok' })
    const ref = createRef<ReaderHandle>()
    renderWithProviders(<ComicReader ref={ref} libraryItem={ebookItem('cbz')} playerOpen={false} keepProgress fileId={null} />)

    expect(await screen.findByText('2 / 3')).toBeInTheDocument()
    expect(auth).toBe('Bearer tok')
    expect(h.opened).toBeInstanceOf(Blob)
    // Page 2 is the saved page: no PATCH for it
    act(() => ref.current!.next())
    expect(await screen.findByText('3 / 3')).toBeInTheDocument()
    await waitFor(() => expect(bodies).toEqual([{ ebookLocation: 3, ebookProgress: 2 / 3 }]))
  })
})

it('shows a nested ComicInfo value as JSON, like Vue interpolation', async () => {
  const { CompressedFile } = await import('libarchive.js/src/compressed-file.js')
  const Ctor = CompressedFile as unknown as new (name: string, content: string) => unknown
  h.files = { 'p1.jpg': new Ctor('p1.jpg', 'a'), 'ComicInfo.xml': new Ctor('ComicInfo.xml', '<ComicInfo><Title>Issue one</Title><Extra><Shelf>A</Shelf></Extra></ComicInfo>') }
  server.use(http.get(apiPath('/api/items/li1/ebook'), () => HttpResponse.arrayBuffer(new Uint8Array([9]).buffer)))
  renderWithProviders(<ComicReader libraryItem={ebookItem('cbz')} playerOpen={false} keepProgress={false} fileId={null} />)
  const key = await screen.findByText('Extra')
  expect(key.parentElement).toHaveTextContent('Extra: { "Shelf": "A" }')
  expect(screen.getByText('Title').parentElement).toHaveTextContent('Title: Issue one')
})
