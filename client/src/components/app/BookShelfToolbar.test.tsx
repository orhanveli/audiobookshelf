import { act, screen, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw/http'
import { describe, expect, test, vi } from 'vitest'
import { bookshelfKeys, useAuthorsMatching, useBookshelfTotal } from '@/api/bookshelf'
import { qk } from '@/api/keys'
import { queryClient } from '@/api/query-client'
import type { SeriesWithProgress } from '@/api/types/bookshelf'
import { useUiStore } from '@/stores/ui'
import { useUserSettings } from '@/stores/user-settings'
import { makeUser } from '@/test/app'
import { LIBRARY_ID, setupLibrary } from '@/test/bookshelf'
import { apiPath, server } from '@/test/msw'
import { renderWithProviders } from '@/test/render'
import { BookShelfToolbar } from './BookShelfToolbar'

function setup(user = makeUser('root')) {
  const library = setupLibrary({ user })
  queryClient.setQueryData(qk.library(LIBRARY_ID), { library, filterdata: { authors: [], genres: [], tags: [], series: [], narrators: [], languages: [], publishers: [], publishedDecades: [] }, issues: 0, numUserPlaylists: 0 })
}

describe('BookShelfToolbar', () => {
  test('library page: the bookshelf total, filter and sort; a sort pick saves the settings', async () => {
    setup()
    const { user } = renderWithProviders(<BookShelfToolbar page="" />)
    expect(await screen.findByText('0 Books')).toBeInTheDocument()
    act(() => useBookshelfTotal.setState({ total: 1234 }))
    expect(screen.getByText('1,234 Books')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: /^Title/ }))
    await user.click(screen.getByRole('menuitem', { name: 'Added At' }))
    expect(useUserSettings.getState().settings).toMatchObject({ orderBy: 'addedAt', orderDesc: false })
    await user.click(screen.getByRole('button', { name: 'More' }))
    await user.click(await screen.findByRole('menuitem', { name: 'Collapse Series' }))
    expect(useUserSettings.getState().settings.collapseSeries).toBe(true)
  })

  test('authors page: match all authors posts each author and flags it while matching', async () => {
    setup()
    server.use(
      http.get(apiPath(`/api/libraries/${LIBRARY_ID}/authors`), () =>
        HttpResponse.json({
          authors: [
            { id: 'a1', name: 'Ann', asin: 'B01' },
            { id: 'a2', name: 'Bob' }
          ]
        })
      )
    )
    const posted: unknown[] = []
    const seen: string[][] = []
    server.use(
      http.post(apiPath('/api/authors/:id/match'), async ({ request, params }) => {
        seen.push([...useAuthorsMatching.getState().ids])
        posted.push([params.id, await request.json()])
        return HttpResponse.json({ updated: false, author: { name: 'x' } })
      })
    )
    const { user } = renderWithProviders(<BookShelfToolbar page="authors" />)
    await user.click(await screen.findByRole('button', { name: 'Match All Authors' }))
    await waitFor(() => expect(posted).toHaveLength(2))
    expect(posted).toEqual([
      ['a1', { asin: 'B01', region: 'us' }],
      ['a2', { q: 'Bob', region: 'us' }]
    ])
    expect(seen).toEqual([['a1'], ['a2']])
    await waitFor(() => expect(useAuthorsMatching.getState().ids).toEqual([]))
  })

  test('series page: mark finished patches every book of the series after confirm', async () => {
    setup()
    const series = { id: 'se1', name: 'Discworld', progress: { libraryItemIds: ['b1', 'b2'], libraryItemIdsFinished: [], isFinished: false } } as unknown as SeriesWithProgress
    queryClient.setQueryData(bookshelfKeys.series(LIBRARY_ID, 'se1'), series)
    const patched = vi.fn()
    server.use(
      http.patch(apiPath('/api/me/progress/batch/update'), async ({ request }) => {
        patched(await request.json())
        return HttpResponse.json({})
      })
    )
    const { user } = renderWithProviders(<BookShelfToolbar selectedSeries={series} />)
    expect(await screen.findByText('Discworld')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'More' }))
    await user.click(await screen.findByRole('menuitem', { name: 'Mark as Finished' }))
    act(() => useUiStore.getState().confirm?.callback(true))
    await waitFor(() =>
      expect(patched).toHaveBeenCalledWith([
        { libraryItemId: 'b1', isFinished: true },
        { libraryItemId: 'b2', isFinished: true }
      ])
    )
    await waitFor(() => expect(queryClient.getQueryData<SeriesWithProgress>(bookshelfKeys.series(LIBRARY_ID, 'se1'))?.progress?.isFinished).toBe(true))
  })

  test('home page for a user: no library filter, only the subtitles item', async () => {
    setup(makeUser('user'))
    const { user } = renderWithProviders(<BookShelfToolbar isHome />)
    await user.click(await screen.findByRole('button', { name: 'More' }))
    expect(screen.getAllByRole('menuitem').map((i) => i.textContent)).toEqual(['Show Subtitles'])
  })
})
