import { Database } from 'bun:sqlite'
import path from 'node:path'
import type { Actor, ContractCase } from '../src/types'

// Neither fixture copy has backups: every `:id` is unknown (404), and `GET /backups` lists none on both servers.
const db = new Database(path.resolve(import.meta.dir, '../fixtures/data/config/absdatabase.sqlite'), { readonly: true })
const backupPath = (JSON.parse(db.query<{ value: string }, []>("SELECT value FROM settings WHERE key = 'server-settings'").get()!.value) as { backupPath: string }).backupPath
db.close()

const nonAdmins: Actor[] = ['user', 'restricted', 'guest', 'tagged']
const upload = (name: string, multipart: ContractCase['multipart'], as: Actor = 'admin'): ContractCase => ({ name: `backups: upload ${name}`, method: 'POST', path: '/api/backups/upload', multipart, as })
const setPath = (name: string, body: unknown): ContractCase => ({ name: `backups: path ${name}`, method: 'PATCH', path: '/api/backups/path', body, as: 'admin' })

export const cases: ContractCase[] = [
  ...(['admin', 'root', 'apikey'] as const).map((as): ContractCase => ({ name: `backups: list as ${as}`, method: 'GET', path: '/api/backups', as })),
  ...nonAdmins.map((as): ContractCase => ({ name: `backups: list as ${as} (403)`, method: 'GET', path: '/api/backups', as })),
  { name: 'backups: list as anon (401)', method: 'GET', path: '/api/backups', as: 'anon' },

  { name: 'backups: create as user (403)', method: 'POST', path: '/api/backups', as: 'user' },
  { name: 'backups: delete as user (403)', method: 'DELETE', path: '/api/backups/2026-01-01T0000', as: 'user' },
  { name: 'backups: download as user (403)', method: 'GET', path: '/api/backups/2026-01-01T0000/download', as: 'user' },
  { name: 'backups: apply as user (403)', method: 'GET', path: '/api/backups/2026-01-01T0000/apply', as: 'user' },
  { name: 'backups: path as user (403)', method: 'PATCH', path: '/api/backups/path', body: { path: '/abs-contract-missing/backups' }, as: 'user' },
  upload('as user (403)', { files: [{ field: 'file', filename: 'x.audiobookshelf', content: 'zip' }] }, 'user'),
  { name: 'backups: delete unknown (404)', method: 'DELETE', path: '/api/backups/2026-01-01T0000', as: 'admin' },
  { name: 'backups: download unknown (404)', method: 'GET', path: '/api/backups/2026-01-01T0000/download', as: 'admin' },
  { name: 'backups: apply unknown (404)', method: 'GET', path: '/api/backups/2026-01-01T0000/apply', as: 'admin' },
  // Express decodes the param while routing: a malformed escape is its 400 page, before the admin check.
  { name: 'backups: delete with a malformed escape as user (400)', method: 'DELETE', path: '/api/backups/%E0', as: 'user' },

  // `req.files` is undefined (no multipart body) or null (no file part): `req.files.file` throws, Express's 500 page.
  { name: 'backups: upload without a body', method: 'POST', path: '/api/backups/upload', as: 'admin' },
  { name: 'backups: upload a JSON body', method: 'POST', path: '/api/backups/upload', body: { file: 'x' }, as: 'admin' },
  upload('with fields only', { fields: { file: 'x' } }),
  // A file under another field name: legacy logs and answers sendStatus(500).
  upload('under another field', { files: [{ field: 'backup', filename: 'x.audiobookshelf', content: 'zip' }] }),

  setPath('missing', {}),
  setPath('empty', { path: '' }),
  setPath('blank', { path: '   ' }),
  setPath('a number', { path: 5 }),
  setPath('an array', { path: ['/abs-contract-missing'] }),
  // `fs.mkdir` makes one level: a missing parent is legacy's 400 text with the path as sent.
  setPath('with a missing parent', { path: '/abs-contract-missing/parent/backups' }),
  setPath('unchanged', { path: backupPath }),
  setPath('unchanged with a trailing slash', { path: `${backupPath}/` })
]
