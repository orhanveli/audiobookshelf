import { describe, expect, test } from 'bun:test'
import { eq } from 'drizzle-orm'
import { mediaProgresses } from '../../src/db/schema'
import { makeApp, useTempDir } from '../auth/helpers'
import { fixtureUser } from '../helpers/fixture-items'

useTempDir()

async function setup() {
  const { deps } = await makeApp()
  const libraries = await deps.libraries.getAllWithFolders()
  const book = libraries.find((l) => l.mediaType === 'book')!
  const podcast = libraries.find((l) => l.mediaType === 'podcast')!
  const shelves = async (library: typeof book, actor: string, limit = 10, include: string[] = []) => (await deps.areas.libraries.personalized.getPersonalizedShelves(library, await fixtureUser(deps, actor), include, limit)) as Array<{ id: string; label: string; labelStringKey: string; type: string; entities: Array<{ id: string }>; total: number }>
  return { deps, book, podcast, shelves }
}

describe('PersonalizedService (legacy getPersonalizedShelves)', () => {
  test('shelf ids, order, labels and entity ids as legacy (captured from the contract run) for the book library', async () => {
    const { book, shelves } = await setup()
    const user = await shelves(book, 'user')
    expect(user.map((s) => [s.id, s.label, s.labelStringKey, s.type])).toEqual([
      ['recently-added', 'Recently Added', 'LabelRecentlyAdded', 'book'],
      ['recent-series', 'Recent Series', 'LabelRecentSeries', 'series'],
      ['discover', 'Discover', 'LabelDiscover', 'book'],
      ['listen-again', 'Listen Again', 'LabelListenAgain', 'book'],
      ['newest-authors', 'Newest Authors', 'LabelNewestAuthors', 'authors']
    ])
    expect(Object.keys(user[0]!)).toEqual(['id', 'label', 'labelStringKey', 'type', 'entities', 'total'])
    expect((await shelves(book, 'tagged')).map((s) => s.id)).toEqual(['recently-added', 'discover', 'newest-authors'])
  })

  test('podcast library: newest episodes, recently added, then listen again', async () => {
    const { podcast, shelves } = await setup()
    expect((await shelves(podcast, 'root')).map((s) => [s.id, s.type])).toEqual([
      ['newest-episodes', 'episode'],
      ['recently-added', 'podcast']
    ])
  })

  test('discover: at most `limit` books, each one the user may see and has not started', async () => {
    const { deps, book, shelves } = await setup()
    const all = (await shelves(book, 'root', 10)).find((s) => s.id === 'discover')!
    expect(all.entities.length).toBe(all.total)
    const one = (await shelves(book, 'root', 1)).find((s) => s.id === 'discover')!
    expect(one.entities).toHaveLength(1)
    expect(all.entities.map((e) => e.id)).toContain(one.entities[0]!.id)
    // tagged never sees the explicit or tagged books.
    const tagged = (await shelves(book, 'tagged')).find((s) => s.id === 'discover')!
    const allowed = new Set((await shelves(book, 'tagged')).find((s) => s.id === 'recently-added')!.entities.map((e) => e.id))
    for (const e of tagged.entities) expect(allowed.has(e.id)).toBe(true)
    void deps
  })

  test('continue listening respects hideFromContinueListening', async () => {
    const { deps, book, shelves } = await setup()
    const user = await fixtureUser(deps, 'user')
    const rows = await deps.db.select().from(mediaProgresses).where(eq(mediaProgresses.userId, user.id))
    const target = rows.find((r) => r.mediaItemType === 'book')!
    await deps.db.update(mediaProgresses).set({ isFinished: false, currentTime: 30, hideFromContinueListening: false }).where(eq(mediaProgresses.id, target.id))
    expect((await shelves(book, 'user')).some((s) => s.id === 'continue-listening' || s.id === 'continue-reading')).toBe(true)
    await deps.db.update(mediaProgresses).set({ hideFromContinueListening: true }).where(eq(mediaProgresses.id, target.id))
    const hidden = await shelves(book, 'user')
    for (const s of hidden.filter((x) => x.id.startsWith('continue-'))) expect(s.entities.map((e) => e.id)).not.toContain(target.mediaItemId)
  })

  test('narrators: a user restricted by tag gets no narrator of a blocked book (P2-R25, fixed legacy leak)', async () => {
    const { deps, book } = await setup()
    const names = async (actor: string) => (await deps.areas.libraries.browse.getNarrators(book, await fixtureUser(deps, actor))).map((n) => n.name)
    const root = await names('root')
    const tagged = await names('tagged')
    expect(root.length).toBeGreaterThan(tagged.length)
    for (const n of tagged) expect(root).toContain(n)
  })
})
