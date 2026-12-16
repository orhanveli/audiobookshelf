import type { Database } from 'bun:sqlite'
import baselineSql from './baseline.sql' with { type: 'text' }
import { createDb } from './index'

const MIN_VERSION = '2.35.0'
const LEGACY_IMAGE = 'ghcr.io/orhanveli/audiobookshelf:2.38.0'
const VERSION_RE = /^v?(\d+\.\d+\.\d+)/

export class SchemaVersionError extends Error {
  constructor(
    message: string,
    readonly dbVersion: string | null
  ) {
    super(message)
    this.name = 'SchemaVersionError'
  }
}

// Same extraction as legacy MigrationManager.extractVersionFromTag (MigrationManager.js:252).
const extractVersion = (tag: string | null | undefined): string | null => tag?.match(VERSION_RE)?.[1] ?? null
const compare = (a: string, b: string): number => Bun.semver.order(a, b)

/** Compare the server version with a raw stored value; unparsable stored values are a SchemaVersionError. */
function compareRaw(serverVersion: string, raw: string, what: string): number {
  try {
    return compare(serverVersion, raw)
  } catch {
    throw new SchemaVersionError(`Unrecognised database ${what} "${raw}".`, raw)
  }
}

const isEmpty = (sqlite: Database): boolean =>
  sqlite.query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' LIMIT 1").get() === null

function readMeta(sqlite: Database, key: 'version' | 'maxVersion'): string | null {
  const hasTable = sqlite.query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'migrationsMeta'").get()
  if (!hasTable) return null
  return sqlite.query<{ value: string }, [string]>('SELECT value FROM migrationsMeta WHERE key = ?').get(key)?.value ?? null
}

/** An empty database passes: applyBaselineIfEmpty creates it afterwards. */
export function assertSchemaVersion(sqlite: Database, serverVersion: string): void {
  if (isEmpty(sqlite)) return

  const raw = readMeta(sqlite, 'version')
  // Legacy (MigrationManager.js:209-224) treats a migrationsMeta table without both rows as broken.
  if (raw === null || readMeta(sqlite, 'maxVersion') === null) {
    throw new SchemaVersionError(
      `Database has no schema version information. Start ${LEGACY_IMAGE} once against this database to upgrade it, then retry.`,
      raw
    )
  }

  const dbVersion = extractVersion(raw)
  if (dbVersion === null) throw new SchemaVersionError(`Unrecognised database schema version "${raw}".`, raw)

  if (compare(dbVersion, MIN_VERSION) < 0) {
    throw new SchemaVersionError(
      `Database schema version ${raw} is older than the minimum supported ${MIN_VERSION}. Start ${LEGACY_IMAGE} once against this database to upgrade it, then retry.`,
      raw
    )
  }
  if (compare(dbVersion, serverVersion) > 0) {
    throw new SchemaVersionError(
      `Database schema version ${raw} is newer than this server (${serverVersion}). Run a server version >= ${raw}, or restore a backup taken before the upgrade.`,
      raw
    )
  }
}

/**
 * Fresh install, as legacy does it (MigrationManager.js:244 inserts version=<server>, maxVersion=0.0.0, then
 * init() line 55-63 raises maxVersion to <server> because it is greater): both rows end up at serverVersion.
 */
export function applyBaselineIfEmpty(sqlite: Database, serverVersion: string): boolean {
  if (!isEmpty(sqlite)) return false
  // Raw SQL (the baseline is many statements) inside the same immediate transaction idiom as every other write (PORTING step 6).
  createDb(sqlite).transaction(
    () => {
      sqlite.run(baselineSql)
      sqlite.run("INSERT INTO migrationsMeta (key, value) VALUES ('version', ?), ('maxVersion', ?)", [serverVersion, serverVersion])
    },
    { behavior: 'immediate' }
  )
  return true
}

/**
 * No migrations exist yet, so this only does what legacy does around an empty migration run:
 * raise maxVersion when the server is newer (MigrationManager.js:55-63, 300-310), then set version to the
 * server version unless it already equals it (runMigrations lines 80-84, updateDatabaseVersion 312-322).
 */
export function stampVersion(sqlite: Database, serverVersion: string): void {
  const rawVersion = readMeta(sqlite, 'version')
  const rawMaxVersion = readMeta(sqlite, 'maxVersion')
  if (rawVersion === null || rawMaxVersion === null) {
    throw new SchemaVersionError('Cannot stamp version: migrationsMeta rows are missing.', rawVersion)
  }
  // Legacy passes both stored strings to semver raw (only the server version goes through extractVersionFromTag), so a
  // prerelease like 2.39.0-beta.1 is older than 2.39.0 and gets rewritten. semver throws on garbage; so do we.
  const raiseMax = compareRaw(serverVersion, rawMaxVersion, 'max schema version') > 0
  const sameVersion = compareRaw(serverVersion, rawVersion, 'schema version') === 0
  createDb(sqlite).transaction(
    () => {
      if (raiseMax) sqlite.run("UPDATE migrationsMeta SET value = ? WHERE key = 'maxVersion'", [serverVersion])
      if (!sameVersion) sqlite.run("UPDATE migrationsMeta SET value = ? WHERE key = 'version'", [serverVersion])
    },
    { behavior: 'immediate' }
  )
}
