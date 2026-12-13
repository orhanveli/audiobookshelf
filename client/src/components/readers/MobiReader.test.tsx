import { screen, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw/http'
import { expect, it, vi } from 'vitest'
import { useSession } from '@/stores/session'
import { apiPath, server } from '@/test/msw'
import { renderWithProviders } from '@/test/render'
import { MobiReader } from './MobiReader'
import { ebookItem } from './reader-fixtures'

const h = vi.hoisted(() => ({ data: null as ArrayBuffer | null }))
vi.mock('@/vendor/ebooks/mobi', () => ({
  default: class {
    constructor(data: ArrayBuffer) {
      h.data = data
    }
    render() {
      return Promise.resolve(new DOMParser().parseFromString('<html><body><p>Mobi text</p></body></html>', 'text/html').documentElement)
    }
  }
}))

it('fetches the book with the Authorization header and renders it into an iframe that runs no script', async () => {
  let request: Request | null = null
  server.use(
    http.get(apiPath('/api/items/li1/ebook'), ({ request: r }) => {
      request = r
      return HttpResponse.arrayBuffer(new Uint8Array([7]).buffer)
    })
  )
  useSession.setState({ accessToken: 'tok' })
  renderWithProviders(<MobiReader libraryItem={ebookItem('mobi')} playerOpen={false} keepProgress={false} fileId={null} />)

  const iframe = await screen.findByTitle<HTMLIFrameElement>('html-viewer')
  // Legacy's iframe had no sandbox; book HTML (event-handler attributes) must not run script here.
  expect(iframe.getAttribute('sandbox')).toBe('allow-same-origin')
  await waitFor(() => expect(iframe.contentDocument!.body).toHaveTextContent('Mobi text'))
  expect(new Uint8Array(h.data!)).toEqual(new Uint8Array([7]))
  expect(request!.headers.get('authorization')).toBe('Bearer tok')
  expect(new URL(request!.url).search).toBe('')
})
