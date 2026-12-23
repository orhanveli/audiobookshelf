import { Database } from 'bun:sqlite'
import { afterEach } from 'bun:test'
import { existsSync } from 'node:fs'
import { dirname } from 'node:path'
import buildRoots from '../../contract/fixtures/data/build-roots.json'

// Bun accepts a custom SQLite path only before the first Database exists, and every test file shares
// one process. Select it here (macOS dev only: the system SQLite cannot load extensions) so test order doesn't matter.
if (process.env.SQLITE_CUSTOM_LIB_PATH) Database.setCustomSQLite(process.env.SQLITE_CUSTOM_LIB_PATH)

// The fixture database names folders of the machine it was built on, outside every test's temp folder. A test that makes them
// also breaks contract runs on that machine.
const fixtureBuildDir = dirname(buildRoots.metadata)
afterEach(() => {
  if (existsSync(fixtureBuildDir)) throw new Error(`${fixtureBuildDir} exists: a test used a path of the fixture database (backupPath?) instead of its temp folder. Remove it and run again.`)
})
