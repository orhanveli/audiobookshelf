import { Database } from 'bun:sqlite'
import path from 'node:path'
import type { ContractCase } from '../src/types'

const db = new Database(path.resolve(import.meta.dir, '../fixtures/data/config/absdatabase.sqlite'), { readonly: true })
const ebookOnly = db.query<{ id: string }, []>("SELECT li.id FROM libraryItems li JOIN books b ON b.id = li.mediaId WHERE b.title = 'Ebook Only'").get()!.id
db.close()

export const cases: ContractCase[] = [
  // EmailManager: no SMTP host is configured, so transporter.verify fails: legacy's 400 text.
  { name: 'emails: test as admin', method: 'POST', path: '/api/emails/test', as: 'admin' },
  { name: 'emails: send ebook as admin', method: 'POST', path: '/api/emails/send-ebook-to-device', body: { libraryItemId: ebookOnly, deviceName: 'Kindle' }, as: 'admin' }
]
