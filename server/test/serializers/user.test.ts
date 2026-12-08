import { describe, expect, test } from 'bun:test'
import { userToOldJSONMinimal } from '../../src/serializers/user'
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
