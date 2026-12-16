import { describe, expect, test } from 'bun:test'
import { mediaItemShares } from '../../src/db/schema'
import { mediaItemShareJSONForClient, mediaItemShareToJSON, mediaItemShareToJSONForClient } from '../../src/serializers/media-item-share'
import { makeApp, useTempDir } from '../auth/helpers'

useTempDir()

// Key lists copied from legacy models/MediaItemShare.js: `toJSON()` is every column in model attribute order (the model's
// attributes, then Sequelize's createdAt/updatedAt, then the `userId` foreign key the association adds); `toJSONForClient()` is explicit.
const KEYS = ['id', 'mediaItemId', 'mediaItemType', 'slug', 'pash', 'expiresAt', 'extraData', 'isDownloadable', 'createdAt', 'updatedAt', 'userId']
const CLIENT_KEYS = ['id', 'mediaItemId', 'mediaItemType', 'slug', 'expiresAt', 'createdAt', 'updatedAt', 'isDownloadable']

async function fixtureShare() {
  const { deps } = await makeApp()
  return (await deps.db.select().from(mediaItemShares))[0]!
}

describe('mediaItemShareToJSON (legacy mediaItemShare.toJSON())', () => {
  test('every column, in legacy order, with Date values', async () => {
    const row = await fixtureShare()
    const json = mediaItemShareToJSON(row)
    expect(Object.keys(json)).toEqual(KEYS)
    expect(json).toMatchObject({ id: row.id, slug: 'fixture-share', mediaItemType: 'book', isDownloadable: true, expiresAt: null, extraData: null })
    expect(json.createdAt).toBeInstanceOf(Date)
    expect(json.userId).toBe(row.userId)
  })

  test('an expiry stays a Date', async () => {
    const row = await fixtureShare()
    const expiresAt = new Date('2031-01-02T03:04:05.678Z')
    expect(mediaItemShareToJSON({ ...row, expiresAt }).expiresAt).toEqual(expiresAt)
  })
})

describe('mediaItemShareToJSONForClient (legacy MediaItemShare.toJSONForClient)', () => {
  test('no pash, userId or extraData; legacy order', async () => {
    const row = await fixtureShare()
    const json = mediaItemShareToJSONForClient({ ...row, pash: 'secret', extraData: { a: 1 } })
    expect(Object.keys(json)).toEqual(CLIENT_KEYS)
    expect(JSON.stringify(json)).not.toContain('secret')
  })
})

describe('mediaItemShareJSONForClient (what ShareManager sends and returns: toJSON() minus pash, userId, extraData)', () => {
  test('keeps toJSON order', async () => {
    const row = await fixtureShare()
    const json = mediaItemShareJSONForClient(mediaItemShareToJSON({ ...row, pash: 'secret' }))
    expect(Object.keys(json)).toEqual(['id', 'mediaItemId', 'mediaItemType', 'slug', 'expiresAt', 'isDownloadable', 'createdAt', 'updatedAt'])
  })
})
