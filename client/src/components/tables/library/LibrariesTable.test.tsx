import { act, screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw/http'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { qk } from '@/api/keys'
import { addUpdateLibrary } from '@/api/libraries'
import type { Library } from '@/api/types/library'
import { useUiStore } from '@/stores/ui'
import { apiPath, server } from '@/test/msw'
import { renderWithProviders } from '@/test/render'
import { LibrariesTable } from './LibrariesTable'

let dnd: { onDragEnd: (e: { active: { id: string }; over: { id: string } | null }) => void }
vi.mock('@dnd-kit/core', async (orig) => ({
  ...(await orig<typeof import('@dnd-kit/core')>()),
  DndContext: (props: typeof dnd & { children: React.ReactNode }) => {
    dnd = props
    return <>{props.children}</>
  }
}))

const lib = (id: string, name: string, displayOrder: number, mediaType = 'book') => ({ id, name, displayOrder, mediaType, icon: 'database', folders: [], settings: {} }) as unknown as Library
const libraries = [lib('b', 'Podcasts', 2, 'podcast'), lib('a', 'Books', 1), lib('c', 'Third', 3)]

function setup(onShowLibraryModal = vi.fn()) {
  server.use(http.get(apiPath('/api/libraries'), () => HttpResponse.json({ libraries })))
  const result = renderWithProviders(<LibrariesTable onShowLibraryModal={onShowLibraryModal} />, { session: { user: { id: 'u', type: 'root', permissions: {} } as never } })
  result.queryClient.setQueryData(qk.libraries(), libraries)
  return { ...result, onShowLibraryModal }
}

describe('LibrariesTable', () => {
  beforeEach(() => vi.useRealTimers())

  it('lists libraries by display order', async () => {
    setup()
    const names = (await screen.findAllByTestId('library-name')).map((n) => n.textContent)
    expect(names).toEqual(['Books', 'Podcasts', 'Third'])
  })

  it('a library added through the socket cache update shows up in order', async () => {
    setup()
    await screen.findAllByTestId('library-name')
    act(() => addUpdateLibrary(lib('d', 'Fourth', 4)))
    await waitFor(() => expect(screen.getAllByTestId('library-name').map((n) => n.textContent)).toEqual(['Books', 'Podcasts', 'Third', 'Fourth']))
  })

  it('drag reorder posts the legacy order body after the drag settles', async () => {
    let body: unknown
    server.use(
      http.post(apiPath('/api/libraries/order'), async ({ request }) => {
        body = await request.json()
        return HttpResponse.json({ libraries: [] })
      })
    )
    setup()
    await screen.findAllByTestId('library-name')
    dnd.onDragEnd({ active: { id: 'c' }, over: { id: 'a' } })
    await waitFor(
      () =>
        expect(body).toEqual([
          { newOrder: 1, oldOrder: 3, id: 'c' },
          { newOrder: 2, oldOrder: 1, id: 'a' },
          { newOrder: 3, oldOrder: 2, id: 'b' }
        ]),
      { timeout: 2000 }
    )
  })

  it('does not post when the order is unchanged', async () => {
    const post = vi.fn()
    server.use(http.post(apiPath('/api/libraries/order'), () => (post(), HttpResponse.json({}))))
    setup()
    await screen.findAllByTestId('library-name')
    dnd.onDragEnd({ active: { id: 'a' }, over: { id: 'a' } })
    await new Promise((r) => setTimeout(r, 700))
    expect(post).not.toHaveBeenCalled()
  })

  it('the first-library button opens the modal for a new library', async () => {
    server.use(http.get(apiPath('/api/libraries'), () => HttpResponse.json({ libraries: [] })))
    const onShow = vi.fn()
    const { user, queryClient } = renderWithProviders(<LibrariesTable onShowLibraryModal={onShow} />, { session: { user: { id: 'u', type: 'root', permissions: {} } as never } })
    queryClient.setQueryData(qk.libraries(), [])
    await user.click(await screen.findByRole('button', { name: 'Add your first library' }))
    expect(onShow).toHaveBeenCalledWith(null)
  })

  it('scan posts force=0; match books gets /matchall', async () => {
    const urls: string[] = []
    server.use(
      http.post(apiPath('/api/libraries/a/scan'), ({ request }) => (urls.push(new URL(request.url).search), HttpResponse.json({}))),
      http.get(apiPath('/api/libraries/a/matchall'), () => (urls.push('matchall'), HttpResponse.json({})))
    )
    const { user } = setup()
    const row = (await screen.findByText('Books')).closest('.item') as HTMLElement
    await user.click(within(row).getByRole('button', { name: 'Scan' }))
    await waitFor(() => expect(urls).toEqual(['?force=0']))
    await user.click(within(row).getByText('more_vert'))
    await user.click(await screen.findByRole('option', { name: 'Match Books' }))
    await waitFor(() => expect(urls).toEqual(['?force=0', 'matchall']))
  })

  it('delete from the mobile action list confirms, then deletes', async () => {
    let deleted = ''
    server.use(http.delete(apiPath('/api/libraries/a'), () => ((deleted = 'a'), HttpResponse.json({}))))
    const { user } = setup()
    const row = (await screen.findByText('Books')).closest('.item') as HTMLElement
    await user.click(within(row).getByText('more_vert'))
    await user.click(await screen.findByRole('option', { name: 'Delete' }))
    expect(deleted).toBe('')
    useUiStore.getState().confirm?.callback(true)
    await waitFor(() => expect(deleted).toBe('a'))
  })

  it('edit opens the modal with the library', async () => {
    const { user, onShowLibraryModal } = setup()
    const row = (await screen.findByText('Books')).closest('.item') as HTMLElement
    await user.click(within(row).getByText('more_vert'))
    await user.click(await screen.findByRole('option', { name: 'Edit' }))
    expect(onShowLibraryModal).toHaveBeenCalledWith(expect.objectContaining({ id: 'a' }))
  })
})
