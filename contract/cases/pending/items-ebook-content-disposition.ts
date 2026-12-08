// Pending: Bun adds `Content-Disposition: filename="book.epub"` to a file-backed response body whose type it does not show
// inline (epub, pdf, octet-stream), which Express's send never sends. Row "Bun-added Content-Disposition" in
// server/porting/items.md; the fix belongs to the shared `sendFile` (http/send-file.ts). Move these into
// contract/cases/items-files.ts when it lands.
import { Database } from 'bun:sqlite'
import path from 'node:path'
import type { ContractCase } from '../../src/types'

const db = new Database(path.resolve(import.meta.dir, '../../fixtures/data/config/absdatabase.sqlite'), { readonly: true })
const ebook = db.query<{ id: string }, [string]>('SELECT id FROM libraryItems WHERE title = ?').get('Ebook Only')!.id
const epub = db
  .query<{ ino: string }, [string]>("SELECT json_extract(j.value, '$.ino') AS ino FROM libraryItems li, json_each(li.libraryFiles) j WHERE li.id = ? AND json_extract(j.value, '$.metadata.filename') = 'book.epub'")
  .get(ebook)!.ino
db.close()

export const cases: ContractCase[] = [
  { name: 'items: ebook Ebook Only as user', method: 'GET', path: `/api/items/${ebook}/ebook`, as: 'user' },
  { name: 'items: ebook Ebook Only by file id as tagged', method: 'GET', path: `/api/items/${ebook}/ebook/${epub}`, as: 'tagged' },
  { name: 'items: ebook Ebook Only range as user', method: 'GET', path: `/api/items/${ebook}/ebook`, as: 'user', headers: { range: 'bytes=10-19' } }
]
