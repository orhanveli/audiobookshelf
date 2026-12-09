import { screen, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw/http'
import { describe, expect, it, vi } from 'vitest'
import { api } from '@/lib/http'
import { toast } from '@/lib/toast'
import { fakeSocketModule } from '@/test/fake-socket'
import { makeBook, recordRequests, setupEditModal } from '@/test/item-edit-fixtures'
import { apiPath, server } from '@/test/msw'

vi.mock('socket.io-client', () => fakeSocketModule())

async function openCover(item = makeBook()) {
  const r = setupEditModal({ item, tab: 'cover' })
  await screen.findByPlaceholderText('Image URL from the web')
  return r
}

describe('Cover tab', () => {
  it('sets the cover from a URL with POST { url }', async () => {
    const calls = recordRequests()
    const { user } = await openCover()
    await user.type(screen.getByPlaceholderText('Image URL from the web'), 'https://example.com/c.jpg')
    await user.click(screen.getByRole('button', { name: 'Submit' }))
    await waitFor(() => expect(calls).toHaveLength(1))
    expect(calls[0]).toMatchObject({ method: 'POST', path: '/api/items/li1/cover', body: { url: 'https://example.com/c.jpg' } })
    await waitFor(() => expect(screen.getByPlaceholderText('Image URL from the web')).toHaveValue(''))
  })

  it('refuses a URL that is not http(s)', async () => {
    const calls = recordRequests()
    const error = vi.spyOn(toast, 'error')
    const { user } = await openCover()
    await user.type(screen.getByPlaceholderText('Image URL from the web'), 'ftp://x')
    await user.click(screen.getByRole('button', { name: 'Submit' }))
    expect(error).toHaveBeenCalledWith('Invalid URL')
    expect(calls).toEqual([])
  })

  it('uploads the picked file as multipart field cover after the preview', async () => {
    URL.createObjectURL = vi.fn(() => 'blob:preview')
    URL.revokeObjectURL = vi.fn()
    // undici (MSW's fetch) cannot serialize jsdom's File in a multipart body, so the request is checked at the API layer.
    const post = vi.spyOn(api, 'post').mockResolvedValue({})
    const { user } = await openCover()
    const file = new File(['img'], 'c.png', { type: 'image/png' })
    await user.upload(document.body.querySelector('input[type="file"]') as HTMLInputElement, file)
    await user.click(await screen.findByRole('button', { name: 'Upload' }))
    await waitFor(() => expect(post).toHaveBeenCalledTimes(1))
    const [path, body] = post.mock.calls[0]
    expect(path).toBe('/api/items/li1/cover')
    expect(body).toBeInstanceOf(FormData)
    expect((body as FormData).get('cover')).toBe(file)
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Upload' })).toBeNull())
  })

  it('removes the cover with DELETE', async () => {
    const calls = recordRequests()
    const item = makeBook()
    item.media.coverPath = '/books/x/cover.jpg'
    const { user } = await openCover(item)
    await user.click(screen.getByText('delete'))
    await waitFor(() => expect(calls).toHaveLength(1))
    expect(calls[0]).toMatchObject({ method: 'DELETE', path: '/api/items/li1/cover' })
  })

  it('loads local images with the Authorization header, not a token in the URL (P4-R18), and sets one with PATCH', async () => {
    URL.createObjectURL = vi.fn(() => 'blob:local')
    URL.revokeObjectURL = vi.fn()
    const fileGets: { url: string; auth: string | null }[] = []
    server.use(
      http.get(apiPath('/api/items/:id/file/:ino'), ({ request }) => {
        fileGets.push({ url: request.url, auth: request.headers.get('authorization') })
        return new HttpResponse(new Blob(['img']), { headers: { 'content-type': 'image/jpeg' } })
      })
    )
    const calls = recordRequests()
    const item = makeBook(
      'li1',
      {},
      {
        libraryFiles: [
          { ino: 'ino1', fileType: 'image', metadata: { path: '/books/x/folder.jpg' } },
          { ino: 'ino2', fileType: 'audio', metadata: { path: '/books/x/a.mp3' } }
        ]
      }
    )
    const { user } = await openCover(item)
    expect(screen.getByText('1 local image')).toBeInTheDocument()
    expect(fileGets).toEqual([])
    await user.click(screen.getByRole('button', { name: 'Show' }))
    await waitFor(() => expect(fileGets).toHaveLength(1))
    expect(new URL(fileGets[0].url).pathname).toBe(apiPath('/api/items/li1/file/ino1'))
    expect(new URL(fileGets[0].url).search).toBe('')
    expect(fileGets[0].auth).toBe('Bearer token1')
    await waitFor(() => expect(document.querySelector('img[src="blob:local"]')).not.toBeNull())
    await user.click(document.querySelector('img[src="blob:local"]') as HTMLElement)
    await waitFor(() => expect(calls).toHaveLength(1))
    expect(calls[0]).toMatchObject({ method: 'PATCH', path: '/api/items/li1/cover', body: { cover: '/books/x/folder.jpg' } })
  })

  it('searches covers over the socket, keeps only the current request, and cancels', async () => {
    const calls = recordRequests()
    const { user, socket } = await openCover()
    socket().trigger('connect')
    await user.click(screen.getByRole('button', { name: 'Search' }))
    const emit = socket().emit.mock.calls.find((c) => c[0] === 'search_covers')
    expect(emit?.[1]).toMatchObject({ title: 'Book li1', author: 'Author A', provider: 'google', podcast: false })
    const requestId = (emit?.[1] as { requestId: string }).requestId
    expect(localStorage.getItem('book-cover-provider')).toBe('google')
    expect(await screen.findByText('Loading...')).toBeInTheDocument()

    socket().trigger('cover_search_result', { requestId: 'other', provider: 'google', covers: ['https://x/ignored.jpg'], total: 1 })
    socket().trigger('cover_search_result', { requestId, provider: 'google', covers: ['https://x/1.jpg', 'https://x/2.jpg'], total: 2 })
    socket().trigger('cover_search_result', { requestId, provider: 'audible', covers: ['https://x/2.jpg'], total: 1 })
    expect(document.querySelectorAll('img[src^="https://x/"]')).toHaveLength(2)
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(socket().emit).toHaveBeenCalledWith('cancel_cover_search', requestId)
    expect(screen.getByRole('button', { name: 'Search' })).toBeInTheDocument()

    await user.click(document.querySelector('img[src="https://x/1.jpg"]') as HTMLElement)
    await waitFor(() => expect(calls).toHaveLength(1))
    expect(calls[0]).toMatchObject({ method: 'POST', path: '/api/items/li1/cover', body: { url: 'https://x/1.jpg' } })
  })

  it('migrates a stored book cover provider of "all" to "best" once', async () => {
    localStorage.setItem('book-cover-provider', 'all')
    await openCover()
    expect(localStorage.getItem('book-cover-provider')).toBe('best')
    expect(localStorage.getItem('book-cover-provider-migrated')).toBe('true')
  })
})
