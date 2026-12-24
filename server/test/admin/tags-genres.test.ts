import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { LibraryFilterData } from '../../src/services/filter-data-cache'
import { makeApp, useTempDir } from '../auth/helpers'
import { fixtureItemIds } from '../helpers/fixture-items'
import { recordingPorts } from '../helpers/recording-ports'

useTempDir()

const filterData = (tags: string[], genres: string[]): LibraryFilterData => ({
  authors: [],
  genres,
  tags,
  series: [],
  narrators: [],
  languages: [],
  publishers: [],
  publishedDecades: [],
  bookCount: 0,
  authorCount: 0,
  seriesCount: 0,
  podcastCount: 0,
  numIssues: 0,
  loadedAt: Date.now()
})

async function setup() {
  const { ports, calls } = recordingPorts()
  const { deps } = await makeApp({ ports })
  deps.filterData.set('lib-a', filterData(['adult', 'other'], ['Fiction', 'Mystery']))
  deps.filterData.set('lib-b', filterData(['other'], ['Mystery']))
  const emitted = () => calls.filter((c) => c.port === 'realtime').map((c) => [c.method, c.args[0], (c.args[1] as { id: string }).id])
  return { deps, service: deps.areas.admin.tagsGenres, emitted }
}

describe('tags and genres', () => {
  test('rename: one item_updated per changed item, the filter data renamed in every loaded library, metadata.json rewritten', async () => {
    const { deps, service, emitted } = await setup()
    const { book1 } = fixtureItemIds()
    expect(await service.renameTag('adult', 'mature')).toEqual({ tagMerged: false, numItemsUpdated: 1 })
    expect(emitted()).toEqual([['libraryItemEmitter', 'item_updated', book1]])
    expect(deps.filterData.get('lib-a')!.tags).toEqual(['mature', 'other'])
    expect(deps.filterData.get('lib-b')!.tags).toEqual(['other'])
    const metadata = JSON.parse(readFileSync(join(deps.config.metadataPath, 'items', book1, 'metadata.json'), 'utf8'))
    expect(metadata.tags).toEqual(['mature'])
    expect(await service.getAllTags()).toEqual(['mature'])
  })

  test('rename to an existing genre is a merge: only items that had the old genre change', async () => {
    const { deps, service, emitted } = await setup()
    const { solo } = fixtureItemIds()
    expect(await service.renameGenre('Mystery', 'Fiction')).toEqual({ genreMerged: true, numItemsUpdated: 1 })
    expect(emitted()).toEqual([['libraryItemEmitter', 'item_updated', solo]])
    // Legacy replaceGenreInFilterData splices the new name in place of the old one, even when it is already listed.
    expect(deps.filterData.get('lib-a')!.genres).toEqual(['Fiction', 'Fiction'])
    expect(deps.filterData.get('lib-b')!.genres).toEqual(['Fiction'])
    expect((await deps.libraryItems.getExpandedById(solo))!.media.genres).toEqual(['Fiction'])
  })

  test('delete: removed from every item that has it and from the filter data', async () => {
    const { deps, service, emitted } = await setup()
    const { solo, book1 } = fixtureItemIds()
    expect(await service.deleteGenre('Fiction')).toBe(2)
    expect(
      emitted()
        .map((e) => e[2])
        .sort()
    ).toEqual([solo, book1].sort())
    expect(deps.filterData.get('lib-a')!.genres).toEqual(['Mystery'])
    expect(await service.getAllGenres()).toEqual(['Mystery'])
    expect(await service.deleteTag('nope')).toBe(0)
  })
})
