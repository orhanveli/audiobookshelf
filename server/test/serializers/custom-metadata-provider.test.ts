import { expect, test } from 'bun:test'
import { createdCustomMetadataProviderToJSON, customMetadataProviderToClientJson, customMetadataProviderToJSON } from '../../src/serializers/custom-metadata-provider'

const now = new Date('2026-01-02T03:04:05.000Z')
const row = { id: 'p1', name: 'Stub', mediaType: 'book', url: 'https://provider.test', authHeaderValue: 'Bearer x', extraData: null, createdAt: now, updatedAt: now }

test('toClientJson (socket payloads): legacy key order', () => {
  expect(Object.keys(customMetadataProviderToClientJson(row))).toEqual(['id', 'name', 'mediaType', 'slug'])
  expect(customMetadataProviderToClientJson(row).slug).toBe('custom-p1')
})

test('toJSON of a found row: model attribute order', () => {
  expect(Object.keys(customMetadataProviderToJSON(row))).toEqual(['id', 'name', 'mediaType', 'url', 'authHeaderValue', 'extraData', 'createdAt', 'updatedAt'])
})

test('toJSON of the created instance: the keys set, id first, updatedAt before createdAt', () => {
  const created = { name: 5, mediaType: 'book', url: 'https://provider.test', authHeaderValue: null, id: 'p2', createdAt: now, updatedAt: now }
  expect(Object.keys(createdCustomMetadataProviderToJSON(created))).toEqual(['id', 'name', 'mediaType', 'url', 'authHeaderValue', 'updatedAt', 'createdAt'])
  // The values as sent, not as stored
  expect(createdCustomMetadataProviderToJSON(created).name).toBe(5)
})
