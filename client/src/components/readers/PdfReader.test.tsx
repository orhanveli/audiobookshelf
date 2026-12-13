import { act, screen, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw/http'
import { createRef, type ReactNode } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { useSession } from '@/stores/session'
import { apiPath, server } from '@/test/msw'
import { renderWithProviders } from '@/test/render'
import { PdfReader } from './PdfReader'
import type { ReaderHandle } from './Reader'
import { ebookItem, userWithLocation } from './reader-fixtures'

interface DocProps {
  file: { url: string }
  options: { httpHeaders: Record<string, string> }
  onLoadSuccess: (pdf: { numPages: number }) => void
  onLoadError: (e: Error & { status?: number }) => void
  children: ReactNode
}
const h = vi.hoisted(() => ({ docs: [] as DocProps[] }))

vi.mock('react-pdf', () => ({
  pdfjs: { GlobalWorkerOptions: {} },
  Document: (props: DocProps) => {
    h.docs.push(props)
    return <div data-testid="pdf-document">{props.children}</div>
  },
  Page: ({ pageNumber }: { pageNumber: number }) => <div data-testid="pdf-page">{pageNumber}</div>
}))

const lastDoc = () => h.docs[h.docs.length - 1]

function renderPdf(opts: { keepProgress?: boolean; location?: string | null } = {}) {
  h.docs = []
  useSession.setState({ user: userWithLocation(opts.location ?? null), accessToken: 'tok' })
  const ref = createRef<ReaderHandle>()
  renderWithProviders(<PdfReader ref={ref} libraryItem={ebookItem('pdf')} playerOpen={false} keepProgress={opts.keepProgress ?? true} fileId={null} />)
  return ref
}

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

describe('PdfReader', () => {
  it('loads the ebook URL with the Authorization header, not a token in the URL', async () => {
    renderPdf()
    await screen.findByTestId('pdf-document')
    expect(lastDoc().file.url).toBe(apiPath('/api/items/li1/ebook'))
    expect(lastDoc().options.httpHeaders).toEqual({ Authorization: 'Bearer tok' })
  })

  it('next page sends PATCH with the page and (page - 1) / numPages', async () => {
    const bodies = patches()
    const ref = renderPdf()
    await screen.findByTestId('pdf-document')
    act(() => lastDoc().onLoadSuccess({ numPages: 5 }))
    act(() => ref.current!.next())
    expect(screen.getByTestId('pdf-page')).toHaveTextContent('2')
    await waitFor(() => expect(bodies).toEqual([{ ebookLocation: 2, ebookProgress: 0.2 }]))
  })

  it('resumes at the saved page when it is in range', async () => {
    renderPdf({ location: '3' })
    await screen.findByTestId('pdf-document')
    act(() => lastDoc().onLoadSuccess({ numPages: 5 }))
    expect(screen.getByTestId('pdf-page')).toHaveTextContent('3')
  })

  it('keepProgress false never writes progress and ignores the saved page', async () => {
    const bodies = patches()
    const ref = renderPdf({ keepProgress: false, location: '3' })
    await screen.findByTestId('pdf-document')
    act(() => lastDoc().onLoadSuccess({ numPages: 5 }))
    expect(screen.getByTestId('pdf-page')).toHaveTextContent('1')
    act(() => ref.current!.next())
    await new Promise((r) => setTimeout(r, 50))
    expect(bodies).toEqual([])
  })

  it('a 401 refreshes the token once and rebuilds the source with the new token', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    let refreshes = 0
    server.use(
      http.post(apiPath('/auth/refresh'), () => {
        refreshes++
        return HttpResponse.json({ user: { accessToken: 'new-tok' } })
      })
    )
    renderPdf()
    await screen.findByTestId('pdf-document')
    const unauthorized = Object.assign(new Error('Unexpected server response (401)'), { status: 401 })
    act(() => {
      lastDoc().onLoadError(unauthorized)
      lastDoc().onLoadError(unauthorized)
    })
    await waitFor(() => expect(lastDoc().options.httpHeaders).toEqual({ Authorization: 'Bearer new-tok' }))
    expect(refreshes).toBe(1)
  })
})
