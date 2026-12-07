import { Database } from 'bun:sqlite'

// Bun accepts a custom SQLite path only before the first Database exists, and every test file shares
// one process. Select it here (macOS dev only: the system SQLite cannot load extensions) so test order doesn't matter.
if (process.env.SQLITE_CUSTOM_LIB_PATH) Database.setCustomSQLite(process.env.SQLITE_CUSTOM_LIB_PATH)
