import { Database } from 'bun:sqlite'
import { readFileSync, writeFileSync } from 'node:fs'

/** Overwrites the start of the `bookAuthors` primary key index: rows still read, `integrity_check` and writes to the table fail. */
export function damageIndex(file: string): void {
  const db = new Database(file)
  const { offset } = db.query<{ offset: number }, []>("SELECT (rootpage - 1) * (SELECT page_size FROM pragma_page_size) AS offset FROM sqlite_master WHERE name = 'sqlite_autoindex_bookAuthors_1'").get()!
  db.close()
  const bytes = readFileSync(file)
  bytes.fill(0xff, offset, offset + 100)
  writeFileSync(file, bytes)
  // A write makes other open connections drop their cached pages.
  const other = new Database(file)
  other.run("UPDATE users SET lastSeen = lastSeen WHERE username = 'root'")
  other.close()
}
