import type { apiKeys } from '../db/schema'

export type ApiKeyRow = typeof apiKeys.$inferSelect
/** The `user` / `createdByUser` includes: `attributes: ['id', 'username', 'type']`. */
export type ApiKeyUserRef = { id: string; username: string | null; type: string | null }

/**
 * Legacy `ApiKey.toJSON()` (Sequelize's: every column in model order, dates as ISO strings through `JSON.stringify`, then the
 * includes). `createdByUser` only where legacy includes it (`getAll`). The key itself is not a column: it is never here.
 */
export function apiKeyToJSON(key: ApiKeyRow, user: ApiKeyUserRef | null, createdByUser?: ApiKeyUserRef | null) {
  return {
    id: key.id,
    name: key.name,
    description: key.description,
    expiresAt: key.expiresAt,
    lastUsedAt: key.lastUsedAt,
    isActive: key.isActive,
    permissions: key.permissions,
    createdAt: key.createdAt,
    updatedAt: key.updatedAt,
    userId: key.userId,
    createdByUserId: key.createdByUserId,
    user,
    ...(createdByUser !== undefined && { createdByUser })
  }
}

/** A key just created (`ApiKeyController.create`): the values given to `create` in their order, then the timestamps Sequelize adds on save. */
export function createdApiKeyToJSON(key: ApiKeyRow, user: ApiKeyUserRef | null) {
  return {
    id: key.id,
    name: key.name,
    expiresAt: key.expiresAt,
    userId: key.userId,
    isActive: key.isActive,
    createdByUserId: key.createdByUserId,
    updatedAt: key.updatedAt,
    createdAt: key.createdAt,
    user
  }
}
