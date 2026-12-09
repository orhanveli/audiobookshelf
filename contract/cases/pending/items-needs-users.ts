// Never loaded (`cases/pending/` is not discovered): A2 item cases that need A3's users routes for their `setup`.
// Move them into `contract/cases/items-write.ts` once `PATCH /api/users/:id` is on feat/modernize-stack.
import { Database } from 'bun:sqlite'
import path from 'node:path'
import type { ContractCase } from '../../src/types'

const db = new Database(path.resolve(import.meta.dir, '../../fixtures/data/config/absdatabase.sqlite'), { readonly: true })
const itemId = (title: string) => db.query<{ id: string }, [string]>('SELECT id FROM libraryItems WHERE title = ?').get(title)!.id
const ebook = itemId('Ebook Only')
const book1 = itemId('Book 1')
const tagged = db.query<{ id: string }, []>("SELECT id FROM users WHERE username = 'tagged'").get()!.id
db.close()

// `tagged` cannot see Book 1 (tag `adult`); root gives it `update` and `delete` first, so the 403 is the batch access check
// (`ensureUserCanAccessLibraryItemsForBatch`), not the permission check. Nothing is written.
const grant = [{ method: 'PATCH' as const, path: `/api/users/${tagged}`, as: 'root' as const, body: { permissions: { update: true, delete: true } } }]

export const itemsNeedsUsers: ContractCase[] = [
  {
    name: 'items: batch update with a hidden id as tagged with update (403)',
    method: 'POST',
    path: '/api/items/batch/update',
    as: 'tagged',
    setup: grant,
    mutates: true,
    body: [
      { id: ebook, mediaPayload: { tags: ['x'] } },
      { id: book1, mediaPayload: { tags: ['x'] } }
    ]
  },
  { name: 'items: batch delete with a hidden id as tagged with delete (403)', method: 'POST', path: '/api/items/batch/delete', as: 'tagged', setup: grant, mutates: true, body: { libraryItemIds: [ebook, book1] } }
]
