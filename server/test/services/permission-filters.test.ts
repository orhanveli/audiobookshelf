import { describe, expect, test } from 'bun:test'
import { books, podcasts } from '../../src/db/schema'
import type { UserPermissions } from '../../src/db/json-types'
import { userPermissionBookWhere, userPermissionPodcastWhere } from '../../src/services/permission-filters'
import { makeApp, useTempDir } from '../auth/helpers'
import { fixtureUser } from '../helpers/fixture-items'

useTempDir()

async function setup() {
  const { deps } = await makeApp()
  const bookTitles = async (user: Awaited<ReturnType<typeof fixtureUser>>) => (await deps.db.select({ title: books.title }).from(books).where(userPermissionBookWhere(user)).orderBy(books.title)).map((b) => b.title)
  const podcastTitles = async (user: Awaited<ReturnType<typeof fixtureUser>>) => (await deps.db.select({ title: podcasts.title }).from(podcasts).where(userPermissionPodcastWhere(user))).map((p) => p.title)
  return { deps, bookTitles, podcastTitles, user: (name: string) => fixtureUser(deps, name) }
}

// Fixture: Book 1 is tagged `adult`, Book Solo is explicit, Ebook Only has neither; the podcast has neither.
describe('userPermissionBookWhere (legacy getUserPermissionBookWhereQuery)', () => {
  test('tagged: only Ebook Only', async () => {
    const { bookTitles, user } = await setup()
    expect(await bookTitles(await user('tagged'))).toEqual(['Ebook Only'])
  })

  test('user: all three, and no where clause at all', async () => {
    const { bookTitles, user } = await setup()
    const u = await user('user')
    expect(await bookTitles(u)).toEqual(['Book 1', 'Book Solo', 'Ebook Only'])
    expect(userPermissionBookWhere(u)).toBeUndefined()
  })

  test('guest and restricted (no explicit content): not Book Solo', async () => {
    const { bookTitles, user } = await setup()
    expect(await bookTitles(await user('guest'))).toEqual(['Book 1', 'Ebook Only'])
    expect(await bookTitles(await user('restricted'))).toEqual(['Book 1', 'Ebook Only'])
  })

  test('allow-list, empty allow-list, empty block-list, inactive user', async () => {
    const { bookTitles, user } = await setup()
    const base = await user('user')
    const withPerms = (p: Partial<UserPermissions>) => ({ ...base, permissions: { ...base.permissions, ...p } })
    expect(await bookTitles(withPerms({ accessAllTags: false, selectedTagsNotAccessible: false, itemTagsSelected: ['adult', 'other'] }))).toEqual(['Book 1'])
    expect(await bookTitles(withPerms({ accessAllTags: false, selectedTagsNotAccessible: false, itemTagsSelected: [] }))).toEqual([])
    expect(await bookTitles(withPerms({ accessAllTags: false, selectedTagsNotAccessible: true, itemTagsSelected: [] }))).toEqual(['Book 1', 'Book Solo', 'Ebook Only'])
    expect(await bookTitles({ ...base, isActive: false })).toEqual(['Book 1', 'Ebook Only'])
  })

  test('tag values are bound parameters, not spliced into the SQL', async () => {
    const { bookTitles, user } = await setup()
    const base = await user('user')
    const sneaky = { ...base, permissions: { ...base.permissions, accessAllTags: false, selectedTagsNotAccessible: false, itemTagsSelected: ["adult') OR 1=1 --"] } }
    expect(await bookTitles(sneaky)).toEqual([])
  })
})

describe('userPermissionPodcastWhere (legacy getUserPermissionPodcastWhereQuery)', () => {
  test('the podcast is visible to tagged, guest and user; hidden by an allow-list without its tags', async () => {
    const { podcastTitles, user } = await setup()
    for (const name of ['tagged', 'guest', 'user']) expect(await podcastTitles(await user(name))).toEqual(['Fixture Podcast'])
    const base = await user('user')
    expect(userPermissionPodcastWhere(base)).toBeUndefined()
    expect(await podcastTitles({ ...base, permissions: { ...base.permissions, accessAllTags: false, selectedTagsNotAccessible: false, itemTagsSelected: ['adult'] } })).toEqual([])
  })

  test('an explicit podcast is hidden from a user without explicit content', async () => {
    const { deps, podcastTitles, user } = await setup()
    await deps.db.update(podcasts).set({ explicit: true })
    expect(await podcastTitles(await user('guest'))).toEqual([])
    expect(await podcastTitles(await user('user'))).toEqual(['Fixture Podcast'])
  })
})
