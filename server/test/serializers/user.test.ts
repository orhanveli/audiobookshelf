import { describe, expect, test } from 'bun:test'
import { loadUserMediaProgress, userToOldJSONForBrowser, userToOldJSONMinimal } from '../../src/serializers/user'
import { makeApp, useTempDir } from '../auth/helpers'
import { fixtureUser } from '../helpers/fixture-items'

useTempDir()

describe('userToOldJSONMinimal', () => {
  // Legacy has no User.toOldJSONMinimal; every minimal user it sends is `{ id, username }`: SessionController.getAllWithUserData
  // (the `user` include's attributes) and getOpenSessions (User.getMinifiedUserObjects). See the S6 report.
  test('key order and values: id, username', async () => {
    const { deps } = await makeApp()
    const user = await fixtureUser(deps, 'tagged')
    const json = userToOldJSONMinimal(user)
    expect(Object.keys(json)).toEqual(['id', 'username'])
    expect(json).toEqual({ id: user.id, username: 'tagged' })
  })
})

describe('userToOldJSONForBrowser (legacy User.toOldJSONForBrowser(hideRootToken, minimal))', () => {
  // Legacy's key list (models/User.js:612-632); `isOldToken` is undefined unless set, so JSON drops it.
  const KEYS = ['id', 'username', 'email', 'type', 'token', 'isOldToken', 'mediaProgress', 'seriesHideFromContinueListening', 'bookmarks', 'isActive', 'isLocked', 'lastSeen', 'createdAt', 'permissions', 'librariesAccessible', 'itemTagsSelected', 'hasOpenIDLink']

  test('key order; hideRootToken blanks only root\'s token', async () => {
    const { deps } = await makeApp()
    const root = await fixtureUser(deps, 'root')
    const user = await fixtureUser(deps, 'user')
    const json = userToOldJSONForBrowser(user, await loadUserMediaProgress(deps, user.id), true)
    expect(Object.keys(json)).toEqual(KEYS)
    expect(json.token).toBe(user.token)
    expect(userToOldJSONForBrowser(root, [], true).token).toBe('')
    expect(userToOldJSONForBrowser(root, []).token).toBe(root.token)
  })

  test('minimal drops mediaProgress and bookmarks', async () => {
    const { deps } = await makeApp()
    const user = await fixtureUser(deps, 'user')
    expect(Object.keys(userToOldJSONForBrowser(user, [], false, true))).toEqual(KEYS.filter((k) => k !== 'mediaProgress' && k !== 'bookmarks'))
  })
})

