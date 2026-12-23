// Plan 3 media tools (MT1): `MediaToolsPort.ffprobe` and `metadataObject`. Their permission and 4xx cases are in `cases/items-write.ts`.
import { Database } from 'bun:sqlite'
import path from 'node:path'
import type { ContractCase } from '../src/types'

const db = new Database(path.resolve(import.meta.dir, '../fixtures/data/config/absdatabase.sqlite'), { readonly: true })
const solo = db.query<{ id: string }, [string]>('SELECT id FROM libraryItems WHERE title = ?').get('Book Solo')!.id
const soloAudio = db.query<{ ino: string }, [string]>("SELECT json_extract(f.value, '$.ino') AS ino FROM libraryItems li, json_each(li.libraryFiles) f WHERE li.id = ? AND json_extract(f.value, '$.metadata.filename') = 'book.m4b'").get(solo)!.ino
db.close()

export const cases: ContractCase[] = [
  { name: 'items: ffprobe the Book Solo m4b as admin', method: 'GET', path: `/api/items/${solo}/ffprobe/${soloAudio}`, as: 'admin' },
  { name: 'items: metadata object of Book Solo as admin', method: 'GET', path: `/api/items/${solo}/metadata-object`, as: 'admin' }
]
