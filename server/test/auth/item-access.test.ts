import { describe, expect, test } from 'bun:test'
import { canAccessExplicitContent, canDelete, canDownload, canUpdate, canUpload, checkCanAccessLibraryItem } from '../../src/auth/item-access'
import type { UserPermissions } from '../../src/db/json-types'
import { makeApp, useTempDir } from './helpers'
import { fixtureItemIds, fixtureUser } from '../helpers/fixture-items'

useTempDir()

async function setup() {
  const { deps } = await makeApp()
  const ids = fixtureItemIds()
  const item = async (id: string) => (await deps.libraryItems.getExpandedById(id))!
  return { deps, user: (name: string) => fixtureUser(deps, name), items: { book1: await item(ids.book1), solo: await item(ids.solo), ebook: await item(ids.ebook), podcast: await item(ids.podcast) } }
}

// Fixture: Book 1 is tagged `adult`, Book Solo is explicit, Ebook Only has neither, the podcast is in the Podcasts library.
describe('checkCanAccessLibraryItem (legacy User.checkCanAccessLibraryItem)', () => {
  test('tagged (block-list `adult`, no explicit content): not Book 1 (tag), not Book Solo (explicit), Ebook Only and the podcast yes', async () => {
    const { user, items } = await setup()
    const tagged = await user('tagged')
    expect([items.book1, items.solo, items.ebook, items.podcast].map((i) => checkCanAccessLibraryItem(tagged, i))).toEqual([false, false, true, true])
  })

  test('restricted (Books library only, no explicit content): not the podcast, not Book Solo', async () => {
    const { user, items } = await setup()
    const restricted = await user('restricted')
    expect([items.book1, items.solo, items.ebook, items.podcast].map((i) => checkCanAccessLibraryItem(restricted, i))).toEqual([true, false, true, false])
  })

  test('guest (no explicit content): everything but Book Solo', async () => {
    const { user, items } = await setup()
    const guest = await user('guest')
    expect([items.book1, items.solo, items.ebook, items.podcast].map((i) => checkCanAccessLibraryItem(guest, i))).toEqual([true, false, true, true])
  })

  test('root, admin and user: everything', async () => {
    const { user, items } = await setup()
    for (const name of ['root', 'admin', 'user']) {
      const u = await user(name)
      expect(Object.values(items).every((i) => checkCanAccessLibraryItem(u, i))).toBe(true)
    }
  })

  test('tag allow-list: only items carrying a selected tag; an empty allow-list denies every item', async () => {
    const { user, items } = await setup()
    const base = await user('user')
    const withPerms = (p: Partial<UserPermissions>) => ({ ...base, permissions: { ...base.permissions, ...p } })
    const allowAdult = withPerms({ accessAllTags: false, selectedTagsNotAccessible: false, itemTagsSelected: ['adult'] })
    expect([items.book1, items.solo, items.ebook, items.podcast].map((i) => checkCanAccessLibraryItem(allowAdult, i))).toEqual([true, false, false, false])
    const allowNothing = withPerms({ accessAllTags: false, selectedTagsNotAccessible: false, itemTagsSelected: [] })
    expect(Object.values(items).some((i) => checkCanAccessLibraryItem(allowNothing, i))).toBe(false)
    // An empty block-list blocks nothing.
    const blockNothing = withPerms({ accessAllTags: false, selectedTagsNotAccessible: true, itemTagsSelected: [] })
    expect(Object.values(items).every((i) => checkCanAccessLibraryItem(blockNothing, i))).toBe(true)
  })

  test('an inactive user loses explicit content (legacy canAccessExplicitContent needs isActive)', async () => {
    const { user, items } = await setup()
    const inactive = { ...(await user('user')), isActive: false }
    expect(checkCanAccessLibraryItem(inactive, items.solo)).toBe(false)
    expect(checkCanAccessLibraryItem(inactive, items.ebook)).toBe(true)
  })

  test('no library access: denied before tags and explicit are looked at, also without permissions', async () => {
    const { user, items } = await setup()
    const base = await user('user')
    expect(checkCanAccessLibraryItem({ ...base, permissions: { ...base.permissions, accessAllLibraries: false, librariesAccessible: [] } }, items.ebook)).toBe(false)
    expect(checkCanAccessLibraryItem({ ...base, permissions: null }, items.ebook)).toBe(false)
  })
})

describe('permission helpers (legacy User getters: the permission and isActive)', () => {
  test('values for the fixture users', async () => {
    const { user } = await setup()
    const row = async (name: string) => {
      const u = await user(name)
      return [canUpdate(u), canDelete(u), canDownload(u), canUpload(u), canAccessExplicitContent(u)]
    }
    expect(await row('root')).toEqual([true, true, true, true, true])
    expect(await row('admin')).toEqual([true, false, true, true, true])
    expect(await row('guest')).toEqual([false, false, true, false, false])
  })

  test('an inactive user has none', async () => {
    const { user } = await setup()
    const inactive = { ...(await user('root')), isActive: false }
    expect([canUpdate(inactive), canDelete(inactive), canDownload(inactive), canUpload(inactive), canAccessExplicitContent(inactive)]).toEqual([false, false, false, false, false])
  })
})
