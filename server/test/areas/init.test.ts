import { afterEach, expect, spyOn, test } from 'bun:test'
import * as items from '../../src/areas/items'
import * as libraries from '../../src/areas/libraries'
import * as usersAuth from '../../src/areas/users-auth'
import { makeApp, useTempDir } from '../auth/helpers'

useTempDir()

const spies: Array<{ mockRestore(): void }> = []
afterEach(() => {
  while (spies.length) spies.pop()!.mockRestore()
})

test('buildDeps awaits every bag init in AreaServices key order before it resolves; a bag without init is skipped', async () => {
  const events: string[] = []
  spies.push(
    spyOn(libraries, 'createLibrariesArea').mockImplementation(() => ({
      async init() {
        events.push('libraries start')
        await Bun.sleep(20)
        events.push('libraries done')
      }
    }) as libraries.LibrariesArea),
    spyOn(items, 'createItemsArea').mockImplementation((base) => {
      events.push('items built')
      expect(base.ports).toBeDefined()
      // A stub bag: the test only needs `init`.
      return {
        async init() {
          events.push('items start')
          events.push('items done')
        }
      } as items.ItemsArea
    }),
    spyOn(usersAuth, 'createUsersAuthArea').mockImplementation(() => ({}) as usersAuth.UsersAuthArea)
  )
  const { deps } = await makeApp()
  events.push('resolved')
  // Every bag is built before the first init runs; inits run one after the other.
  expect(events).toEqual(['items built', 'libraries start', 'libraries done', 'items start', 'items done', 'resolved'])
  expect(Object.keys(deps.areas)).toEqual(['libraries', 'items', 'usersAuth', 'playback', 'collectionsFeeds', 'podcasts', 'metadata', 'admin'])
})

test('a rejected init fails startup', async () => {
  spies.push(spyOn(items, 'createItemsArea').mockImplementation(() => ({ init: () => Promise.reject(new Error('init failed')) }) as items.ItemsArea))
  await expect(makeApp()).rejects.toThrow('init failed')
})
