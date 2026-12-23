import { screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw/http'
import { describe, expect, it, vi } from 'vitest'
import { bus } from '@/lib/bus'
import { useUiStore } from '@/stores/ui'
import { apiPath, server } from '@/test/msw'
import { renderWithProviders } from '@/test/render'
import { Page } from './sessions'

const s = (id: string, title: string, extra: object = {}) => ({ id, userId: 'u1', displayTitle: title, displayAuthor: 'Au', libraryItemId: 'li-' + id, episodeId: null, currentTime: 90, timeListening: 30, updatedAt: 1000, playMethod: 0, deviceInfo: null, user: { id: 'u1', username: 'bob' }, ...extra })

function setup(first = [s('a', 'Alpha'), s('b', 'Beta')]) {
  const searches: string[] = []
  server.use(
    http.get(apiPath('/api/users'), () => HttpResponse.json({ users: [{ id: 'u1', username: 'bob', createdAt: 1 }] })),
    http.get(apiPath('/api/sessions/open'), () => HttpResponse.json({ sessions: [s('o', 'Open Book')], shareSessions: [s('sh', 'Shared Book', { mediaPlayer: 'web-share', userId: null, user: null })] })),
    http.get(apiPath('/api/sessions'), ({ request }) => {
      const u = new URL(request.url)
      searches.push(u.search)
      return HttpResponse.json({ sessions: first, total: 25, numPages: 3, page: Number(u.searchParams.get('page')), userId: u.searchParams.get('user') })
    })
  )
  return { searches, ...renderWithProviders(<Page />, { session: { serverSettings: { dateFormat: 'MM/dd/yyyy', timeFormat: 'HH:mm' } as never } }) }
}

describe('config/sessions', () => {
  it('loads page 0 with the default sort, plus open and share sessions', async () => {
    const { searches } = setup()
    expect(await screen.findByText('Alpha')).toBeInTheDocument()
    expect(searches[0]).toBe('?page=0&itemsPerPage=10&sort=updatedAt&desc=1')
    expect(await screen.findByText('Open Book')).toBeInTheDocument()
    expect(screen.getByText('Shared Book')).toBeInTheDocument()
  })

  it('sorting a column reloads the current page with that sort; a second click flips desc', async () => {
    const { searches, user } = setup()
    await screen.findByText('Alpha')
    await user.click(screen.getAllByText('Time Listened')[0])
    await waitFor(() => expect(searches).toContain('?page=0&itemsPerPage=10&sort=timeListening&desc=1'))
    await user.click(screen.getAllByText('Time Listened')[0])
    await waitFor(() => expect(searches).toContain('?page=0&itemsPerPage=10&sort=timeListening&desc=0'))
  })

  it('next page and the user filter change the request', async () => {
    const { searches, user } = setup()
    await screen.findByText('Alpha')
    await user.click(screen.getByRole('button', { name: 'Next' }))
    await waitFor(() => expect(searches).toContain('?page=1&itemsPerPage=10&sort=updatedAt&desc=1'))
    await user.click(screen.getByRole('button', { name: /Filter by User/ }))
    await user.click(await screen.findByRole('menuitem', { name: 'bob' }))
    await waitFor(() => expect(searches).toContain('?page=0&itemsPerPage=10&sort=updatedAt&desc=1&user=u1'))
  })

  it('the user filter also applies to the open sessions and hides share sessions, which have no user', async () => {
    const { user } = setup()
    server.use(
      http.get(apiPath('/api/users'), () =>
        HttpResponse.json({
          users: [
            { id: 'u1', username: 'bob', createdAt: 1 },
            { id: 'u2', username: 'eve', createdAt: 1 }
          ]
        })
      )
    )
    const pick = async (name: string) => {
      await user.click(screen.getByRole('button', { name: /Filter by User/ }))
      await user.click(await screen.findByRole('menuitem', { name }))
    }
    expect(await screen.findByText('Open Book')).toBeInTheDocument()
    await pick('eve')
    await waitFor(() => expect(screen.queryByText('Open Book')).toBeNull())
    expect(screen.queryByText('Shared Book')).toBeNull()
    await pick('bob')
    expect(await screen.findByText('Open Book')).toBeInTheDocument()
    expect(screen.queryByText('Shared Book')).toBeNull()
    await pick('All Users')
    expect(await screen.findByText('Shared Book')).toBeInTheDocument()
  })

  it('batch delete: select, confirm, POST /api/sessions/batch/delete, drop the rows', async () => {
    let body: unknown
    server.use(http.post(apiPath('/api/sessions/batch/delete'), async ({ request }) => ((body = await request.json()), HttpResponse.json({}))))
    const { user } = setup()
    await screen.findByText('Alpha')
    // The overlay over the checkbox is what a pointer hits (legacy).
    await user.click((await screen.findByText('Alpha')).closest('tr')!.querySelector('td .absolute.inset-0')!)
    expect(await screen.findByText('1 selected')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Remove' }))
    expect(body).toBeUndefined()
    useUiStore.getState().confirm?.callback(true)
    await waitFor(() => expect(body).toEqual({ sessions: ['a'] }))
    await waitFor(() => expect(screen.queryByText('Alpha')).not.toBeInTheDocument())
    expect(screen.getByText('Beta')).toBeInTheDocument()
  })

  it('a session row opens the modal; clicking its time plays from there', async () => {
    server.use(http.get(apiPath('/api/items/li-a'), () => HttpResponse.json({ id: 'li-a', libraryId: 'l1', media: { duration: 100, metadata: { title: 'Alpha', authors: [] } } })))
    const play = vi.fn()
    const off = bus.on('play-item', play)
    const { user } = setup()
    const row = (await screen.findByText('Alpha')).closest('tr') as HTMLElement
    await user.click(within(row).getByText('1:30'))
    await waitFor(() => expect(useUiStore.getState().confirm).not.toBeNull())
    useUiStore.getState().confirm?.callback(true)
    expect(play).toHaveBeenCalledWith(expect.objectContaining({ libraryItemId: 'li-a', startTime: 90 }))
    off()
    await user.click(within(row).getByText('Alpha'))
    expect(await screen.findByRole('dialog', { name: 'Session a' })).toBeInTheDocument()
  })

  it('closing an open session reloads the open sessions; removing the last row of the last page loads the previous page', async () => {
    let opens = 0
    server.use(
      http.post(apiPath('/api/session/o/close'), () => HttpResponse.json({})),
      http.delete(apiPath('/api/sessions/a'), () => HttpResponse.json({}))
    )
    const { searches, user } = setup([s('a', 'Alpha')])
    server.use(http.get(apiPath('/api/sessions/open'), () => ((opens += 1), HttpResponse.json({ sessions: [s('o', 'Open Book')], shareSessions: [] }))))
    await user.click(await screen.findByText('Open Book'))
    await user.click(await screen.findByRole('button', { name: 'Close Open Session' }))
    useUiStore.getState().confirm?.callback(true)
    await waitFor(() => expect(opens).toBeGreaterThan(0))
    // Page 2 of 3 with one session left (total 21 at 10 per page): deleting it moves back to page 1.
    server.use(http.get(apiPath('/api/sessions'), ({ request }) => (searches.push(new URL(request.url).search), HttpResponse.json({ sessions: [s('a', 'Alpha')], total: 21, numPages: 3, page: Number(new URL(request.url).searchParams.get('page')) }))))
    await user.click(screen.getByRole('button', { name: 'Next' }))
    await user.click(screen.getByRole('button', { name: 'Next' }))
    await waitFor(() => expect(searches.at(-1)).toContain('page=2'))
    await user.click((await screen.findByText('Alpha')).closest('tr')!.querySelector('td:nth-child(2)')!)
    await user.click(await screen.findByRole('button', { name: 'Delete' }))
    useUiStore.getState().confirm?.callback(true)
    await waitFor(() => expect(searches.at(-1)).toContain('page=1'))
  })
})
