import { describe, expect, test } from 'bun:test'
import { eq } from 'drizzle-orm'
import { collections } from '../../src/db/schema'
import { collectionToOldJSON, collectionToOldJSONExpanded } from '../../src/serializers/collection'
import { libraryItemToOldJSONExpanded } from '../../src/serializers/library-item'
import { makeApp, useTempDir } from '../auth/helpers'
import { fixtureItemIds, fixtureUser } from '../helpers/fixture-items'

useTempDir()

// Key list copied from legacy models/Collection.js `toOldJSON`.
const COLLECTION_KEYS = ['id', 'libraryId', 'name', 'description', 'books', 'lastUpdate', 'createdAt']

async function setup() {
  const { deps } = await makeApp()
  const collection = (await deps.db.select().from(collections).where(eq(collections.name, 'Fixture Collection')))[0]!
  const ids = fixtureItemIds()
  const items = [(await deps.libraryItems.getExpandedById(ids.book1))!, (await deps.libraryItems.getExpandedById(ids.solo))!]
  return { deps, collection, items }
}

describe('collectionToOldJSON (legacy Collection.toOldJSON)', () => {
  test('key order, epoch dates, the given library item ids', async () => {
    const { collection } = await setup()
    const json = collectionToOldJSON(collection, ['a'])
    expect(Object.keys(json)).toEqual(COLLECTION_KEYS)
    expect(json).toEqual({ id: collection.id, libraryId: collection.libraryId, name: 'Fixture Collection', description: 'Contract fixture collection', books: ['a'], lastUpdate: collection.updatedAt.valueOf(), createdAt: collection.createdAt.valueOf() })
    expect(collectionToOldJSON(collection).books).toEqual([])
  })
})

describe('collectionToOldJSONExpanded (legacy Collection.getOldJsonExpanded without include)', () => {
  test('books are the expanded library items, in the given order; no user means no filter', async () => {
    const { collection, items } = await setup()
    const json = collectionToOldJSONExpanded(collection, items)!
    expect(Object.keys(json)).toEqual(COLLECTION_KEYS)
    expect(json.books).toEqual(items.map(libraryItemToOldJSONExpanded))
  })

  test('a user sees only the books they may access (tag block-list, explicit content)', async () => {
    const { deps, collection, items } = await setup()
    const guest = await fixtureUser(deps, 'guest') // no explicit content: Book Solo hidden
    expect(collectionToOldJSONExpanded(collection, items, guest)!.books.map((b) => b.id)).toEqual([items[0]!.id])
    const root = await fixtureUser(deps, 'root')
    expect(collectionToOldJSONExpanded(collection, items, root)!.books).toHaveLength(2)
  })

  test('null when the user may see none of its books; a collection without books stays visible', async () => {
    const { deps, collection, items } = await setup()
    const tagged = await fixtureUser(deps, 'tagged') // tag `adult` blocked, no explicit content
    expect(collectionToOldJSONExpanded(collection, items, tagged)).toBeNull()
    expect(collectionToOldJSONExpanded(collection, [], tagged)!.books).toEqual([])
  })

  test('fixed: an allow-list user does not see an untagged book (legacy skips the tag check for untagged books)', async () => {
    const { deps, collection, items } = await setup()
    const tagged = await fixtureUser(deps, 'tagged')
    // Allow-list of `adult`: Book 1 carries it, Book Solo has no tags (and explicit content is allowed here).
    const allowList = { ...tagged, permissions: { ...tagged.permissions!, selectedTagsNotAccessible: false, accessExplicitContent: true } }
    expect(collectionToOldJSONExpanded(collection, items, allowList)!.books.map((b) => b.id)).toEqual([items[0]!.id])
  })
})
