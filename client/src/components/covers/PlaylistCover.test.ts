import { describe, expect, it } from 'vitest'
import { playlistCovers } from './PlaylistCover'

describe('playlistCovers (legacy PlaylistCover.libraryItemCovers)', () => {
  const items = (n: number) => Array.from({ length: n }, (_, i) => ({ libraryItem: `li${i}` }))
  it('one item fills the cover', () => expect(playlistCovers(items(1))).toEqual(['li0']))
  it('two items make a checker pattern', () => expect(playlistCovers(items(2))).toEqual(['li0', 'li1', 'li1', 'li0']))
  it('three items repeat the first', () => expect(playlistCovers(items(3))).toEqual(['li0', 'li1', 'li2', 'li0']))
  it('more than four keep the first four', () => expect(playlistCovers(items(6))).toEqual(['li0', 'li1', 'li2', 'li3']))
})
