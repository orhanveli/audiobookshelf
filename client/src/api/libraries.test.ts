import { expect, test } from 'vitest'
import { qk } from './keys'
import { updateFilterDataWithItem } from './libraries'
import { queryClient } from './query-client'
import type { LibraryWithFilterData } from './types/library'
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
