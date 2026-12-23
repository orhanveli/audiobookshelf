import { basename, dirname, join } from 'node:path'
import { timestamp } from '../lib/logger'
import { SERVER_VERSION } from '../version'

/** Legacy `objects/Backup.js`; `toJSON` keys in legacy's order. */
export interface BackupJSON {
  id: string
  key: string | null
  backupDirPath: string
  datePretty: string
  fullPath: string
  path: string
  filename: string
  fileSize: number | null
  createdAt: number
  serverVersion: string | null
}

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** Legacy `date.format(d, 'ddd, MMM D YYYY HH:mm')`, server local time. */
const pretty = (d: Date) => `${DAYS[d.getDay()]}, ${MONTHS[d.getMonth()]} ${d.getDate()} ${d.getFullYear()} ${timestamp(d).slice(11, 16)}`

function build(id: string, key: string | null, createdAt: number, serverVersion: string | null, fullPath: string, backupDirPath = dirname(fullPath)): BackupJSON {
  const filename = basename(fullPath)
  return { id, key, backupDirPath, datePretty: pretty(new Date(createdAt)), fullPath, path: join('backups', filename), filename, fileSize: null, createdAt, serverVersion }
}

/** Legacy `construct`: the lines of a backup's `details` entry. Its date decides which backup is the oldest, so one that is no date becomes the file's `mtimeMs`. */
export function backupFromDetails(details: string[], fullPath: string, mtimeMs: number): BackupJSON {
  const [id = '', key = null, dateText = '', serverVersion] = details
  const isDate = dateText.trim() !== '' && !Number.isNaN(new Date(Number(dateText)).getTime())
  const createdAt = isDate ? Number(dateText) : Math.floor(mtimeMs)
  // v2.2.23 and below backups stored '1' as the key
  return build(id, key === '1' ? null : key, createdAt, serverVersion || null, fullPath)
}

/** Legacy `setData`: the id is the local minute, `YYYY-MM-DD[T]HHmm`. */
export function newBackup(backupDirPath: string, now: Date = new Date()): BackupJSON {
  const id = timestamp(now).slice(0, 16).replace(' ', 'T').replace(':', '')
  return build(id, 'sqlite', now.getTime(), SERVER_VERSION, join(backupDirPath, `${id}.audiobookshelf`), backupDirPath)
}

/** Legacy `detailsString`: the content of the `details` entry. */
export const detailsString = (b: BackupJSON): string => [b.id, b.key, b.createdAt, b.serverVersion].join('\n')
