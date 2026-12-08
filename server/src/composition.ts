import { mkdirSync } from 'node:fs'
import type { AppDeps } from './app'
import type { AppConfig } from './config'
import { createDb } from './db'
import { applyBaselineIfEmpty, assertSchemaVersion, stampVersion } from './db/schema-version'
import { openSqlite } from './db/sqlite'
import { logger } from './lib/logger'
import { LibraryService } from './services/libraries'
import { SettingsService } from './services/settings'
import { TokenService } from './services/tokens'
import { UserService } from './services/users'
import { SERVER_VERSION } from './version'

/** Open the DB, gate on its schema version (or create it), stamp the version, create services. */
export async function buildDeps(config: AppConfig): Promise<AppDeps> {
  mkdirSync(config.metadataPath, { recursive: true })
  const sqlite = openSqlite(config)
  try {
    assertSchemaVersion(sqlite, SERVER_VERSION)
    applyBaselineIfEmpty(sqlite, SERVER_VERSION)
    stampVersion(sqlite, SERVER_VERSION)
    const db = createDb(sqlite)
    const settings = new SettingsService(db, config)
    await settings.load()
    // From here on the stored `logLevel` decides what is logged, read on every call.
    logger.useLevel(() => settings.serverSettings.logLevel)
    const users = new UserService(db, sqlite)
    const libraries = new LibraryService(db)
    const tokens = new TokenService({ config, db, sqlite, settings, users })
    await tokens.init()
    return { config, db, sqlite, settings, users, libraries, tokens }
  } catch (error) {
    sqlite.close()
    throw error
  }
}
