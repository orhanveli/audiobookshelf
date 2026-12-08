import { describe, expect, it } from 'vitest'
import type { Library } from '@/api/types/library'
import { libraryRedirect } from './LibrariesDropdown'

const book = { id: 'lib2', mediaType: 'book' } as Library
const podcast = { id: 'lib2', mediaType: 'podcast' } as Library

describe('libraryRedirect (legacy LibrariesDropdown.updateLibrary)', () => {
  it('stays on config pages', () => {
    expect(libraryRedirect('/config/users', 'lib1', book)).toBeNull()
  })
  it('sends a book series page to the series bookshelf', () => {
    expect(libraryRedirect('/library/lib1/series/s1', 'lib1', book)).toEqual({ to: '/library/lib2/bookshelf/series', keepSearch: false })
    expect(libraryRedirect('/library/lib1/series', 'lib1', book)).toEqual({ to: '/library/lib2/bookshelf/series', keepSearch: false })
  })
  it('swaps the id in other library pages, keeping the query only on search', () => {
    expect(libraryRedirect('/library/lib1/series/s1', 'lib1', podcast)).toEqual({ to: '/library/lib2/series/s1', keepSearch: false })
    expect(libraryRedirect('/library/lib1/search', 'lib1', book)).toEqual({ to: '/library/lib2/search', keepSearch: true })
    expect(libraryRedirect('/library/lib1/bookshelf/authors', 'lib1', book)).toEqual({ to: '/library/lib2/bookshelf/authors', keepSearch: false })
  })
  it('goes to the library home from anywhere else', () => {
    expect(libraryRedirect('/item/li1', 'lib1', book)).toEqual({ to: '/library/lib2', keepSearch: false })
  })
})
