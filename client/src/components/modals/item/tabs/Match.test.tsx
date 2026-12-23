import { screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw/http'
import { describe, expect, it, vi } from 'vitest'
import { useUiStore } from '@/stores/ui'
import { fakeSocketModule } from '@/test/fake-socket'
import { makeBook, makePodcast, recordRequests, setupEditModal } from '@/test/item-edit-fixtures'
import { apiPath, server } from '@/test/msw'
import { buildMatchUpdatePayload, initSelectedMatchUsage, prepareMatch } from './Match'

vi.mock('socket.io-client', () => fakeSocketModule())

const bookProviders = [
  { value: 'google', text: 'Google Books' },
  { value: 'audible', text: 'Audible.com' },
  { value: 'custom-storytel', text: 'Storytel' },
  { value: 'custom-dr', text: 'D&R' },
  { value: 'custom-kitapyurdu', text: 'Kitapyurdu' }
]

function serveSearch(results: unknown[] = []) {
  const searches: string[] = []
  server.use(
    http.get(apiPath('/api/search/:entity'), ({ request, params }) => {
      searches.push(`${params.entity as string}?${new URL(request.url).search.slice(1)}`)
      return HttpResponse.json(results)
    })
  )
  return searches
}

describe('Match tab', () => {
  it('lists the providers from /api/search/providers, custom ones included, and searches on open like Match.vue', async () => {
    const searches = serveSearch()
    const { user } = setupEditModal({ tab: 'match', providers: { books: bookProviders } })
    await waitFor(() => expect(searches).toEqual(['books?provider=google&fallbackTitleOnly=1&title=Book%20li1&author=Author%20A&id=li1']))
    await user.click(screen.getByRole('button', { name: /Provider/ }))
    for (const name of ['Storytel', 'D&R', 'Kitapyurdu']) expect(screen.getByRole('menuitem', { name })).toBeInTheDocument()
    expect(await screen.findByText('No Results')).toBeInTheDocument()
  })

  it('uses a stored provider that exists, the ASIN for audible, and drops a stored one that does not exist', async () => {
    localStorage.setItem('book-provider', 'audible')
    const searches = serveSearch()
    const { unmount } = setupEditModal({ item: makeBook('li1', { asin: 'B00X' }), tab: 'match', providers: { books: bookProviders } })
    await waitFor(() => expect(searches).toEqual(['books?provider=audible&fallbackTitleOnly=1&title=B00X&id=li1']))
    unmount()
    localStorage.setItem('book-provider', 'gone')
    searches.length = 0
    setupEditModal({ tab: 'match', providers: { books: bookProviders } })
    await waitFor(() => expect(searches).toHaveLength(1))
    expect(searches[0]).toMatch(/^books\?provider=google&/)
    expect(localStorage.getItem('book-provider')).toBe('google')
  })

  it('searches podcasts with term=', async () => {
    const searches = serveSearch()
    setupEditModal({ item: makePodcast(), tab: 'match' })
    await waitFor(() => expect(searches).toEqual(['podcast?term=Pod%20Show']))
  })

  it('applies only the selected fields of a picked result, then goes back to Details', async () => {
    serveSearch([{ title: 'Match T', author: 'X, Y', series: [{ series: 'S', sequence: '2' }], genres: 'A, B', isbn: '111', cover: 'https://c/1.jpg', covers: [], publishedYear: '1999' }, { title: '' }])
    const calls = recordRequests()
    const { user } = setupEditModal({ tab: 'match' })
    await user.click(await screen.findByText('Match T'))
    expect(screen.getByText('Update Details')).toBeInTheDocument()
    const isbnRow = screen.getByLabelText('ISBN').closest('.ml-4')?.parentElement as HTMLElement
    await user.click(within(isbnRow).getAllByRole('checkbox')[0])
    await user.click(screen.getByRole('button', { name: 'Submit' }))
    await waitFor(() => expect(calls).toHaveLength(1))
    const body = calls[0].body as { metadata: Record<string, unknown>; url?: string }
    expect(calls[0]).toMatchObject({ method: 'PATCH', path: '/api/items/li1/media' })
    expect(body.url).toBe('https://c/1.jpg')
    expect(body.metadata).toEqual({
      title: 'Match T',
      authors: [
        { id: expect.stringMatching(/^new-\d+$/), name: 'X' },
        { id: expect.stringMatching(/^new-\d+$/), name: 'Y' }
      ],
      series: [{ id: expect.stringMatching(/^new-\d+$/), name: 'S', sequence: '2' }],
      genres: ['A', 'B'],
      publishedYear: '1999'
    })
    expect(JSON.parse(localStorage.getItem('selectedMatchUsage') ?? '{}')).toMatchObject({ isbn: false, title: true })
    await waitFor(() => expect(screen.getByRole('tab', { name: 'Details' })).toHaveAttribute('aria-selected', 'true'))
    expect(useUiStore.getState().modals.editItem).toBeDefined()
  })

  it('keeps the picked result and its edits when the item is updated (a downloaded episode)', async () => {
    const searches = serveSearch([{ title: 'Match T', artistName: 'Host' }])
    const item = makePodcast()
    const { user, socket } = setupEditModal({ item, tab: 'match' })
    await user.click(await screen.findByText('Match T'))
    const title = screen.getAllByLabelText('Title').at(-1) as HTMLInputElement
    await user.type(title, ' edited')
    socket().trigger('item_updated', { ...item, updatedAt: 99 })
    expect(screen.getByText('Update Details')).toBeInTheDocument()
    expect(title).toHaveValue('Match T edited')
    expect(searches).toHaveLength(1)
  })

  it('starts over for another item', async () => {
    serveSearch([{ title: 'Match T' }])
    const { user } = setupEditModal({ item: makeBook('li1'), items: [makeBook('li2')], bookshelfBookIds: ['li1', 'li2'], tab: 'match' })
    await user.click(await screen.findByText('Match T'))
    // Legacy's labels are swapped: the next-item arrow is called "Previous".
    await user.click(screen.getByRole('button', { name: 'Previous' }))
    await waitFor(() => expect(screen.queryByText('Update Details')).toBeNull())
    expect(await screen.findByDisplayValue('Book li2')).toBeInTheDocument()
  })

  it('offers an empty, unticked subtitle when the result has none; the stored subtitle and the saved choice stay', async () => {
    serveSearch([{ title: 'Match T: Sub' }])
    const calls = recordRequests()
    const { user } = setupEditModal({ tab: 'match' })
    await user.click(await screen.findByText('Match T: Sub'))
    const subtitle = screen.getByLabelText('Subtitle')
    expect(subtitle).toHaveValue('')
    expect(subtitle).toBeDisabled()
    await user.click(screen.getByRole('button', { name: 'Submit' }))
    await waitFor(() => expect(calls).toHaveLength(1))
    expect((calls[0].body as { metadata: object }).metadata).toEqual({ title: 'Match T: Sub' })
    expect(JSON.parse(localStorage.getItem('selectedMatchUsage') ?? '{}')).toMatchObject({ subtitle: true })
  })

  it('sends a subtitle typed into the empty row once it is ticked; a ticked but empty one is not sent', async () => {
    serveSearch([{ title: 'Match T' }])
    const calls = recordRequests()
    const { user } = setupEditModal({ tab: 'match' })
    const pickAndTick = async () => {
      await user.click(await screen.findByText('Match T'))
      const row = screen.getByLabelText('Subtitle').closest('.ml-4')?.parentElement as HTMLElement
      await user.click(within(row).getAllByRole('checkbox')[0])
    }
    await pickAndTick()
    await user.click(screen.getByRole('button', { name: 'Submit' }))
    await waitFor(() => expect(calls).toHaveLength(1))
    expect((calls[0].body as { metadata: object }).metadata).toEqual({ title: 'Match T' })

    await user.click(await screen.findByRole('tab', { name: 'Match' }))
    await pickAndTick()
    await user.type(screen.getByLabelText('Subtitle'), 'Typed')
    await user.click(screen.getByRole('button', { name: 'Submit' }))
    await waitFor(() => expect(calls).toHaveLength(2))
    expect((calls[1].body as { metadata: object }).metadata).toEqual({ title: 'Match T', subtitle: 'Typed' })
  })

  it('"Select all" follows the rows shown, the empty subtitle included', async () => {
    serveSearch([{ title: 'Match T' }])
    const { user } = setupEditModal({ tab: 'match' })
    await user.click(await screen.findByText('Match T'))
    const boxOf = (label: string) => within(screen.getByLabelText(label).closest('.ml-4')?.parentElement as HTMLElement).getAllByRole('checkbox')[0]
    const all = screen.getByRole('checkbox', { name: 'Select all' })
    expect(all).not.toBeChecked()
    await user.click(all)
    expect(boxOf('Subtitle')).toBeChecked()
    expect(boxOf('Title')).toBeChecked()
    expect(all).toBeChecked()
    await user.click(boxOf('Subtitle'))
    expect(all).not.toBeChecked()
  })

  it('shows no subtitle row for podcasts, which have none', async () => {
    serveSearch([{ title: 'Match T' }])
    const { user } = setupEditModal({ item: makePodcast(), tab: 'match' })
    await user.click(await screen.findByText('Match T'))
    expect(screen.getByText('Update Details')).toBeInTheDocument()
    expect(screen.queryByLabelText('Subtitle')).toBeNull()
  })
})

describe('Match helpers', () => {
  it('prepareMatch: series chips, split lists, empty series dropped', () => {
    expect(prepareMatch({ series: [] })).toEqual({})
    const m = prepareMatch({ series: [{ series: 'S' }], tags: 'a, b', narrator: 'n1,n2', genres: ['g'] })
    expect(m.series).toEqual([{ id: expect.stringMatching(/^new-/), displayName: 'S', name: 'S', sequence: '' }])
    expect(m.tags).toEqual(['a', 'b'])
    expect(m.narrator).toEqual(['n1', 'n2'])
    expect(m.genres).toEqual(['g'])
  })

  it('buildMatchUpdatePayload: podcast author stays text, itunesId becomes a number, tags at the top level, falsy values skipped', () => {
    const usage = initSelectedMatchUsage()
    expect(buildMatchUpdatePayload({ author: 'Host', itunesId: '42', tags: ['t'], explicit: false, narrator: ['n'] }, usage, true)).toEqual({ metadata: { author: 'Host', itunesId: 42, narrators: ['n'] }, tags: ['t'] })
  })

  it('initSelectedMatchUsage keeps only known saved keys', () => {
    localStorage.setItem('selectedMatchUsage', JSON.stringify({ title: false, bogus: false }))
    const usage = initSelectedMatchUsage()
    expect(usage.title).toBe(false)
    expect('bogus' in usage).toBe(false)
  })
})
