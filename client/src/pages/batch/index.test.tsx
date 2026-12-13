import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw/http'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { LibraryItem } from '@/api/types/library-item'
import { routerBasePath } from '@/config'
import { browser } from '@/lib/browser'
import { toast } from '@/lib/toast'
import { useUiStore } from '@/stores/ui'
import { makeLibrary, renderApp, signIn, useAppHandlers } from '@/test/app'
import { fakeSocketModule } from '@/test/fake-socket'
import { makeBook, makePodcast } from '@/test/item-edit-fixtures'
import { apiPath, server } from '@/test/msw'

vi.mock('socket.io-client', () => fakeSocketModule())
vi.mock('@/pages/library/$library/index', () => ({ Page: () => <p>home page</p> }))
vi.mock('@/pages/library/$library/bookshelf/$id', () => ({ Page: () => <p>bookshelf page</p> }))
vi.mock('@/pages/index', () => ({ Page: () => <p>root page</p> }))

const filterdata = { authors: [{ id: 'a1', name: 'Author A' }], genres: ['Fantasy', 'Horror'], tags: ['Tag1', 'Tag2'], series: [{ id: 'se1', name: 'Saga' }], narrators: ['Narrator N'], languages: [], publishers: [], publishedDecades: [] }

function setup(items: LibraryItem[] = [makeBook('li1'), makeBook('li2', { genres: ['Horror'] })], path = '/batch') {
  useAppHandlers([makeLibrary('lib1')])
  const gets: unknown[] = []
  const updates: unknown[] = []
  server.use(
    http.get(apiPath('/api/libraries/:id'), () => HttpResponse.json({ library: makeLibrary('lib1'), filterdata, issues: 0, numUserPlaylists: 0 })),
    http.get(apiPath('/api/search/providers'), () => HttpResponse.json({ providers: { books: [], booksCovers: [], podcasts: [] } })),
    http.post(apiPath('/api/items/batch/get'), async ({ request }) => (gets.push(await request.json()), HttpResponse.json({ libraryItems: items }))),
    http.post(apiPath('/api/items/batch/update'), async ({ request }) => {
      const body = (await request.json()) as unknown[]
      updates.push(body)
      return HttpResponse.json({ success: true, updates: body.length })
    })
  )
  signIn()
  useUiStore.setState({ selectedMediaItems: items.map((i) => ({ id: i.id, mediaType: i.mediaType })) })
  const user = userEvent.setup()
  return { gets, updates, user, ...renderApp(path) }
}
const setupAt = (path: string) => setup(undefined, path)

const usage = (name: string) => screen.getByRole('checkbox', { name })

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => {})
})

describe('batch edit page', () => {
  it('without a selection goes to / and requests nothing', async () => {
    useAppHandlers()
    const batchGet = vi.fn(() => HttpResponse.json({ libraryItems: [] }))
    server.use(http.post(apiPath('/api/items/batch/get'), batchGet))
    signIn()
    const { router } = renderApp('/batch')
    await waitFor(() => expect(router.state.location.pathname).not.toBe('/batch'))
    expect(batchGet).not.toHaveBeenCalled()
  })

  it('loads the selected items with POST /api/items/batch/get and shows one form each; Save starts disabled', async () => {
    const { gets } = setup()
    expect(await screen.findByDisplayValue('Book li1')).toBeInTheDocument()
    expect(screen.getByDisplayValue('Book li2')).toBeInTheDocument()
    expect(gets).toEqual([{ libraryItemIds: ['li1', 'li2'] }])
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled()
  })

  it('apply (overwrite) maps the checked fields onto every form; Save sends only the changed items', async () => {
    const success = vi.spyOn(toast, 'success')
    const { user, updates, router } = setup()
    await screen.findByDisplayValue('Book li1')
    await user.click(screen.getByText('Map details'))
    await user.click(usage('Genres'))
    await user.click(usage('Publish Year'))
    const genres = (screen.getByRole('checkbox', { name: 'Genres' }).closest('div.h-18') as HTMLElement).querySelector('input.abs-multi-select-input') as HTMLInputElement
    await user.type(genres, 'Horror{Enter}')
    await user.type(screen.getAllByLabelText('Publish Year')[0], '1999')
    await user.click(screen.getByRole('button', { name: 'Apply' }))
    expect(success).toHaveBeenCalledWith('Details applied to items')
    await user.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(updates).toHaveLength(1))
    expect(updates[0]).toEqual([
      { id: 'li1', mediaPayload: { metadata: { genres: ['Horror'], publishedYear: '1999' } } },
      { id: 'li2', mediaPayload: { metadata: { publishedYear: '1999' } } }
    ])
    await waitFor(() => expect(router.state.location.pathname).toBe('/library/lib1/bookshelf'))
  })

  it('apply (append) adds tags and keeps the existing ones; the overwrite-only fields are hidden', async () => {
    const { user, updates } = setup()
    await screen.findByDisplayValue('Book li1')
    await user.click(screen.getByText('Map details'))
    await user.click(screen.getByRole('button', { name: 'Append' }))
    expect(screen.queryByRole('checkbox', { name: 'Publish Year' })).toBeNull()
    await user.click(usage('Tags'))
    const tags = (usage('Tags').closest('div.h-18') as HTMLElement).querySelector('input.abs-multi-select-input') as HTMLInputElement
    await user.type(tags, 'Tag2{Enter}')
    await user.click(screen.getByRole('button', { name: 'Apply' }))
    await user.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(updates).toHaveLength(1))
    expect(updates[0]).toEqual([
      { id: 'li1', mediaPayload: { tags: ['Tag1', 'Tag2'] } },
      { id: 'li2', mediaPayload: { tags: ['Tag1', 'Tag2'] } }
    ])
  })

  it('populate from existing collects the checked fields of every item', async () => {
    const { user } = setup()
    await screen.findByDisplayValue('Book li1')
    await user.click(screen.getByText('Map details'))
    await user.click(usage('Genres'))
    await user.click(screen.getByRole('button', { name: 'Populate from existing' }))
    const box = usage('Genres').closest('div.h-18') as HTMLElement
    expect(within(box).getByText('Fantasy')).toBeInTheDocument()
    expect(within(box).getByText('Horror')).toBeInTheDocument()
  })

  it('no form with changes at save time: warning toast and no request', async () => {
    const warning = vi.spyOn(toast, 'warning')
    const { user, updates } = setup([makeBook('li1')])
    await screen.findByDisplayValue('Book li1')
    // Remove the item's tag (a change), then type it back without Enter: Save reads the typed text, so nothing changed.
    const form = screen.getByDisplayValue('Book li1').closest('form') as HTMLElement
    const tagsBox = within(form).getByText('Tag1').closest('.flex-wrap') as HTMLElement
    await user.click(within(tagsBox).getByRole('button', { name: 'Remove' }))
    expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled()
    await user.type(tagsBox.querySelector('input.abs-multi-select-input') as HTMLInputElement, 'Tag1')
    await user.click(screen.getByRole('button', { name: 'Save' }))
    expect(warning).toHaveBeenCalledWith('No updates necessary')
    expect(updates).toEqual([])
  })

  it('a podcast selection shows the podcast forms and only the podcast map fields', async () => {
    setup([makePodcast('pod1')])
    expect(await screen.findByDisplayValue('Pod Show')).toBeInTheDocument()
    await userEvent.click(screen.getByText('Map details'))
    expect(screen.getByRole('checkbox', { name: 'Genres' })).toBeInTheDocument()
    expect(screen.queryByRole('checkbox', { name: 'Authors' })).toBeNull()
    expect(screen.queryByRole('checkbox', { name: 'Abridged' })).toBeNull()
    // The map field's use box and value box, plus the podcast form's own.
    expect(screen.getAllByRole('checkbox', { name: 'Explicit' })).toHaveLength(3)
  })
  it('leaving with unsaved changes becomes a full page load of the target (legacy beforeRouteLeave)', async () => {
    const assign = vi.spyOn(browser, 'assign').mockImplementation(() => {})
    const { user, router } = setup([makeBook('li1')])
    await user.type(await screen.findByDisplayValue('Book li1'), 'x')
    // A blocked navigation never settles.
    void router.navigate({ to: '/library/lib1/bookshelf' } as never)
    await waitFor(() => expect(assign).toHaveBeenCalledWith(routerBasePath + '/library/lib1/bookshelf'))
    expect(router.state.location.pathname).toBe('/batch')
  })
  // Fails until the frozen DefaultLayout clears the selection on the resolved location, not the pending one (legacy's `$route`
  // watcher ran after `asyncData`): the coordinator applies that change, then this becomes a plain `it`. See the Task 14 report.
  it.fails('navigating from the bookshelf with a selection opens batch edit (the layout clears the selection after the page loads)', async () => {
    const { router, gets } = setupAt('/library/lib1/bookshelf')
    expect(await screen.findByText('bookshelf page')).toBeInTheDocument()
    useUiStore.setState({
      selectedMediaItems: [
        { id: 'li1', mediaType: 'book' },
        { id: 'li2', mediaType: 'book' }
      ]
    })
    await router.navigate({ to: '/batch' })
    expect(gets).toEqual([{ libraryItemIds: ['li1', 'li2'] }])
    expect(await screen.findByDisplayValue('Book li1')).toBeInTheDocument()
  })
})
