// Plan 3 media tools (MT2, MT3): `MediaToolsPort.encodeM4b` and `embedMetadata`. The 4xx cases are in `cases/tools.ts`, the events and the cancel in `sockets/media-tools.ts`.
import { Database } from 'bun:sqlite'
import path from 'node:path'
import type { ContractCase } from '../src/types'

const db = new Database(path.resolve(import.meta.dir, '../fixtures/data/config/absdatabase.sqlite'), { readonly: true })
const itemIdOf = (title: string) => db.query<{ id: string }, [string]>('SELECT li.id FROM libraryItems li JOIN books b ON b.id = li.mediaId WHERE b.title = ?').get(title)!.id
const [bookSolo, book1] = [itemIdOf('Book Solo'), itemIdOf('Book 1')]
db.close()

export const cases: ContractCase[] = [
  { name: 'tools: encode as admin', method: 'POST', path: `/api/tools/item/${bookSolo}/encode-m4b`, as: 'admin', mutates: true },
  { name: 'tools: embed as admin', method: 'POST', path: `/api/tools/item/${book1}/embed-metadata?forceEmbedChapters=1`, as: 'admin', mutates: true },
  { name: 'tools: batch embed as admin', method: 'POST', path: '/api/tools/batch/embed-metadata?backup=1', body: { libraryItemIds: [book1, bookSolo] }, as: 'admin', mutates: true }
]
