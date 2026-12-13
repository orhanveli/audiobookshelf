import { describe, expect, test } from 'bun:test'
import { apiKeyToJSON, createdApiKeyToJSON, type ApiKeyRow } from '../../src/serializers/api-key'

const now = new Date('2026-01-02T03:04:05.006Z')
const key: ApiKeyRow = { id: 'k', name: 'n', description: null, expiresAt: null, lastUsedAt: null, isActive: true, permissions: null, createdAt: now, updatedAt: now, userId: 'u', createdByUserId: 'a' }
const ref = { id: 'u', username: 'user', type: 'user' }

describe('API key serializers (legacy Sequelize ApiKey.toJSON)', () => {
  test('apiKeyToJSON: model attributes in order, then user and createdByUser; dates as ISO strings in JSON', () => {
    const json = apiKeyToJSON(key, ref, null)
    expect(Object.keys(json)).toEqual(['id', 'name', 'description', 'expiresAt', 'lastUsedAt', 'isActive', 'permissions', 'createdAt', 'updatedAt', 'userId', 'createdByUserId', 'user', 'createdByUser'])
    expect(JSON.parse(JSON.stringify(json)).createdAt).toBe('2026-01-02T03:04:05.006Z')
  })

  test('apiKeyToJSON without createdByUser (update): no createdByUser key', () => {
    expect(Object.keys(apiKeyToJSON(key, ref))).not.toContain('createdByUser')
  })

  test('createdApiKeyToJSON: the values given to create in order, then updatedAt, createdAt, user; never the secret', () => {
    const json = createdApiKeyToJSON(key, ref)
    expect(Object.keys(json)).toEqual(['id', 'name', 'expiresAt', 'userId', 'isActive', 'createdByUserId', 'updatedAt', 'createdAt', 'user'])
  })
})
