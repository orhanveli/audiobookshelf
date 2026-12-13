import { Database } from 'bun:sqlite'
import path from 'node:path'
import type { Actor, ContractCase } from '../src/types'

// Ids come from the committed fixture so a rebuilt fixture keeps the cases valid.
const db = new Database(path.resolve(import.meta.dir, '../fixtures/data/config/absdatabase.sqlite'), { readonly: true })
const userIdOf = (username: string) => db.query<{ id: string }, [string]>('SELECT id FROM users WHERE username = ?').get(username)!.id
const rootId = userIdOf('root')
const userId = userIdOf('user')
const keyId = db.query<{ id: string }, [string]>('SELECT id FROM apiKeys WHERE name = ?').get('contract-key')!.id // owned by `admin`
db.close()

const unknown = '00000000-0000-4000-8000-000000000000'
const actors: Actor[] = ['root', 'admin', 'user', 'restricted', 'guest', 'tagged', 'apikey', 'anon']

// A created key: random uuid, a JWT carrying it (also signed at a different second on each server), creation time and the expiry derived from it.
const createdResponse = ['/apiKey/apiKey', '/apiKey/id', '/apiKey/expiresAt', '/apiKey/createdAt', '/apiKey/updatedAt']
// Row i of the apiKeys table, and entry i of the listed keys (same pointer).
const createdRow = (i: number) => [`/apiKeys/${i}/id`, `/apiKeys/${i}/expiresAt`, `/apiKeys/${i}/createdAt`, `/apiKeys/${i}/updatedAt`]
const createGroup: Partial<ContractCase> = { mutates: true, pairGroup: 'api-keys: create', dbTables: ['apiKeys'], allow: [...createdResponse, ...createdRow(1), ...createdRow(2)] }
const keyUpdated = ['/apiKey/updatedAt', '/apiKeys/0/updatedAt'] // request time on each server
const updateGroup: Partial<ContractCase> = { mutates: true, pairGroup: 'api-keys: update', dbTables: ['apiKeys'], allow: keyUpdated }
// Security fix (porting/users-auth.md): with nothing to change legacy answers the key's whole user row, password hash and old token included.
// The body is shorter by those fields.
const fixedLength = { 'content-length': '\\d+' }
const fullUserRow = ['email', 'pash', 'token', 'isActive', 'isLocked', 'lastSeen', 'permissions', 'bookmarks', 'extraData', 'createdAt', 'updatedAt'].map((k) => `/apiKey/user/${k}`)
// The fixture key moved to root before the case (setup as root), so only root may change it; legacy lets an admin delete it.
const rootKey: Partial<ContractCase> = { mutates: true, pairGroup: 'api-keys: root key', dbTables: ['apiKeys'], setup: [{ method: 'PATCH', path: `/api/api-keys/${keyId}`, as: 'root', body: { userId: rootId } }], allow: keyUpdated }

export const cases: ContractCase[] = [
  ...actors.map((as): ContractCase => ({ name: `api-keys: list as ${as}`, method: 'GET', path: '/api/api-keys', as })),

  // Create, composed.
  ...[
    { name: 'create for user as admin', body: { name: 'user key', userId, expiresIn: 3600, isActive: true } },
    { name: 'create for root as root (no expiry, inactive)', as: 'root' as const, body: { name: 'root key', userId: rootId } },
    { name: 'create for root as admin (403)', body: { name: 'nope', userId: rootId } },
    { name: 'create without a name (400)', body: { userId } },
    { name: 'create with a non-string name (400)', body: { name: 5, userId } },
    { name: 'create with a negative expiresIn (400)', body: { name: 'x', userId, expiresIn: -5 } },
    { name: 'create with a string expiresIn (400)', body: { name: 'x', userId, expiresIn: '60' } },
    { name: 'create without a userId (400)', body: { name: 'x' } },
    { name: 'create for an unknown user (400)', body: { name: 'x', userId: unknown } },
    { name: 'create as user (403)', as: 'user' as const, body: { name: 'x', userId } }
  ].map((c): ContractCase => ({ name: `api-keys: ${c.name}`, method: 'POST', path: '/api/api-keys', as: c.as ?? 'admin', body: c.body, ...createGroup })),
  { name: 'api-keys: list after create as admin', method: 'GET', path: '/api/api-keys', as: 'admin', ...createGroup },

  // Update, composed.
  ...[
    { name: 'deactivate', body: { isActive: false } },
    { name: 'deactivate again (no change)', body: { isActive: false }, allow: fullUserRow, headerMasks: fixedLength },
    { name: 'update with nothing to change', body: {}, allow: fullUserRow, headerMasks: fixedLength },
    { name: 'update with a non-boolean isActive (400)', body: { isActive: 'yes' } },
    { name: 'update with a non-string userId (400)', body: { userId: 5 } },
    { name: 'update to an unknown user (400)', body: { userId: unknown } },
    { name: 'update to root as admin (403)', body: { userId: rootId } },
    { name: 'update as user (403)', body: { isActive: true }, as: 'user' as const },
    { name: 'update unknown (404)', id: unknown, body: { isActive: true } },
    { name: 'move to user and reactivate', body: { userId, isActive: true } }
  ].map(
    (c): ContractCase => ({
      name: `api-keys: ${c.name}`,
      method: 'PATCH',
      path: `/api/api-keys/${c.id ?? keyId}`,
      as: c.as ?? 'admin',
      body: c.body,
      ...updateGroup,
      allow: [...keyUpdated, ...(c.allow ?? [])],
      ...(c.headerMasks && { headerMasks: c.headerMasks })
    })
  ),

  { name: 'api-keys: update root key as admin (403)', method: 'PATCH', path: `/api/api-keys/${keyId}`, as: 'admin', body: { isActive: false }, ...rootKey },
  { name: 'api-keys: update root key as root', method: 'PATCH', path: `/api/api-keys/${keyId}`, as: 'root', body: { isActive: false }, ...rootKey },
  // Legacy quirk pinned: delete has no root check.
  { name: 'api-keys: delete root key as admin', method: 'DELETE', path: `/api/api-keys/${keyId}`, as: 'admin', ...rootKey },

  ...[
    { name: 'delete unknown (404)', id: unknown },
    { name: 'delete as user (403)', id: keyId, as: 'user' as const },
    { name: 'delete', id: keyId },
    { name: 'list after delete', id: null }
  ].map(
    (c): ContractCase =>
      c.id === null
        ? { name: `api-keys: ${c.name}`, method: 'GET', path: '/api/api-keys', as: 'admin', mutates: true, pairGroup: 'api-keys: delete', dbTables: ['apiKeys'] }
        : { name: `api-keys: ${c.name}`, method: 'DELETE', path: `/api/api-keys/${c.id}`, as: c.as ?? 'admin', mutates: true, pairGroup: 'api-keys: delete', dbTables: ['apiKeys'] }
  )
]
