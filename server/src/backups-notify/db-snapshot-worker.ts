import { Database } from 'bun:sqlite'

declare const self: Worker

/** One snapshot per worker (`db-snapshot.ts`): `VACUUM INTO` blocks its thread, so it must not run on the server's. */
self.onmessage = ({ data }: MessageEvent<{ dbPath: string; outPath: string }>) => {
  try {
    const db = new Database(data.dbPath, { readonly: true })
    try {
      // node-sqlite3's default: wait for a write in progress instead of failing at once.
      db.run('PRAGMA busy_timeout = 1000')
      db.run('VACUUM INTO ?', [data.outPath])
    } finally {
      db.close()
    }
    self.postMessage({ ok: true })
  } catch (error) {
    self.postMessage({ ok: false, message: error instanceof Error ? error.message : String(error) })
  }
}
