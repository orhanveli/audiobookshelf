// Plan 3 media tools (MT2): `MediaToolsPort.encodeM4b`. The 4xx cases are in `cases/tools.ts`, the events and the cancel in `sockets/media-tools.ts`.
import { Database } from 'bun:sqlite'
import path from 'node:path'
import type { ContractCase } from '../src/types'

const db = new Database(path.resolve(import.meta.dir, '../fixtures/data/config/absdatabase.sqlite'), { readonly: true })
const bookSolo = db.query<{ id: string }, [string]>('SELECT li.id FROM libraryItems li JOIN books b ON b.id = li.mediaId WHERE b.title = ?').get('Book Solo')!.id
db.close()

export const cases: ContractCase[] = [{ name: 'tools: encode as admin', method: 'POST', path: `/api/tools/item/${bookSolo}/encode-m4b`, as: 'admin', mutates: true }]
