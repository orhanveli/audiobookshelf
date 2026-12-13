import type { customMetadataProviders } from '../db/schema'

// Legacy `models/CustomMetadataProvider.js`.

export type CustomMetadataProviderRow = typeof customMetadataProviders.$inferSelect

/** What `POST /custom-metadata-providers` was sent; Sequelize also takes numbers and booleans for a STRING column. */
export type ProviderValue = string | number | boolean | null
export interface NewCustomMetadataProvider {
  name: ProviderValue
  mediaType: ProviderValue
  url: string
  authHeaderValue: ProviderValue
}

/** `getSlug()`. */
export const providerSlug = (id: string) => `custom-${id}`

/** `toClientJson()`: safe for every client (no URL, no auth header). */
export function customMetadataProviderToClientJson(row: { id: string; name: unknown; mediaType: unknown }) {
  return { id: row.id, name: row.name, mediaType: row.mediaType, slug: providerSlug(row.id) }
}

/** `toJSON()` of a `findAll()` row: every column in model attribute order, dates stay `Date`s. */
export function customMetadataProviderToJSON(row: CustomMetadataProviderRow) {
  return {
    id: row.id,
    name: row.name,
    mediaType: row.mediaType,
    url: row.url,
    authHeaderValue: row.authHeaderValue,
    extraData: row.extraData,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt
  }
}

/**
 * `toJSON()` of the instance `create()` returned: only the keys the route set, in Sequelize's order (the id default first,
 * the timestamps last, `updatedAt` before `createdAt`), holding the values as sent, not as stored.
 */
export function createdCustomMetadataProviderToJSON(id: string, values: NewCustomMetadataProvider, now: Date) {
  return { id, name: values.name, mediaType: values.mediaType, url: values.url, authHeaderValue: values.authHeaderValue, updatedAt: now, createdAt: now }
}
