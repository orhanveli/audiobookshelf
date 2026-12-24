import { QueryClientProvider } from '@tanstack/react-query'
import { renderHook, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw/http'
import { expect, test, vi } from 'vitest'
import { useSession } from '@/stores/session'
import { apiPath, server } from '@/test/msw'
import { qk } from './keys'
import { ensureLibrary, updateFilterDataWithItem, useLibraries } from './libraries'
import { queryClient } from './query-client'
import type { LibraryWithFilterData } from './types/library'
import type { User } from './types/user'
import type { LibraryItem } from './types/library-item'

const filterdata = { authors: [{ id: 'a2', name: 'Zed' }], genres: ['Sci-Fi'], tags: [], series: [], narrators: [], languages: [], publishers: [], publishedDecades: ['2010'] }

test('updateFilterDataWithItem adds new values sorted, replaces known authors, ignores other libraries', () => {
  queryClient.setQueryData<LibraryWithFilterData>(qk.library('lib1'), { library: { id: 'lib1' }, filterdata, issues: 0, numUserPlaylists: 0 } as unknown as LibraryWithFilterData)
  const item = {
    id: 'li1',
    libraryId: 'lib1',
    mediaType: 'book',
    media: {
      tags: ['b', 'a'],
      metadata: {
        authors: [
          { id: 'a1', name: 'Amy' },
          { id: 'a2', name: 'Zed Renamed' }
        ],
        series: [{ id: 's1', name: 'S', sequence: '1' }],
        genres: ['Fantasy', 'Sci-Fi'],
        narrators: ['N'],
        publisher: 'P',
        publishedYear: '1999',
        language: 'en'
      }
    }
  } as unknown as LibraryItem

  updateFilterDataWithItem('lib1', item)
  updateFilterDataWithItem('lib2', item)

  expect(queryClient.getQueryData<LibraryWithFilterData>(qk.library('lib1'))?.filterdata).toEqual({
    authors: [
      { id: 'a1', name: 'Amy' },
      { id: 'a2', name: 'Zed Renamed' }
    ],
    genres: ['Fantasy', 'Sci-Fi'],
    tags: ['a', 'b'],
    series: [{ id: 's1', name: 'S' }],
    narrators: ['N'],
    languages: ['en'],
    publishers: ['P'],
    publishedDecades: ['1990', '2010']
  })
  expect(filterdata.genres).toEqual(['Sci-Fi'])
})

test('ensureLibrary does not seed qk.libraries(): a later useLibraries still fetches the full list', async () => {
  const lib = (id: string) => ({ id, name: id, mediaType: 'book' })
  const list = vi.fn(() => HttpResponse.json({ libraries: [lib('lib1'), lib('lib2')] }))
  server.use(
    http.get(apiPath('/api/libraries/lib1'), () => HttpResponse.json({ library: lib('lib1'), filterdata: filterdata, issues: 0, numUserPlaylists: 0 })),
    http.get(apiPath('/api/libraries'), list)
  )
  useSession.setState({ user: { id: 'u1', type: 'root', permissions: { accessAllLibraries: true } } as unknown as User })

  await expect(ensureLibrary('lib1')).resolves.not.toBeNull()
  const { result } = renderHook(() => useLibraries(), { wrapper: ({ children }) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider> })

  await waitFor(() => expect(result.current.data).toHaveLength(2))
  expect(list).toHaveBeenCalledTimes(1)
})
