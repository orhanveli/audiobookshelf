import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { createAreas, initAreas } from './areas'
import type { AppDeps, BaseDeps } from './deps'
import type { AppConfig } from './config'
import { createDb } from './db'
import { applyBaselineIfEmpty, assertSchemaVersion, stampVersion } from './db/schema-version'
import { openSqlite } from './db/sqlite'
import { sweepUploadTempFiles } from './http/upload'
import { logger } from './lib/logger'
import { useSortingPrefixes } from './lib/sorting'
import type { Plan3Ports } from './ports'
import { noopPorts } from './ports/noop'
import { FeedCore } from './services/feed-core'
import { FilterDataCache } from './services/filter-data-cache'
import { LibraryItemService } from './services/library-items'
import { LibraryService } from './services/libraries'
import { ShareRegistry } from './services/share-registry'
import { SettingsService } from './services/settings'
import { TokenService } from './services/tokens'
import { UserService } from './services/users'
import { SERVER_VERSION } from './version'

/**
 * Open the DB, gate on its schema version (or create it), stamp the version, create services and area bags, run the bags' `init()`.
 * `opts.ports` replaces the no-op Plan 3 ports (tests pass `recordingPorts().ports`).
 */
export async function buildDeps(config: AppConfig, opts: { ports?: Plan3Ports } = {}): Promise<AppDeps> {
  mkdirSync(config.metadataPath, { recursive: true })
  // Legacy Server.js logs which outbound request filter mode is active.
  if (config.ssrf.expProxySupport) logger.info('[Server] Experimental Proxy Support Enabled, SSRF Request Filter was Disabled')
  else if (config.ssrf.disabled) logger.info('[Server] SSRF Request Filter Disabled')
  else if (config.ssrf.whitelist.length) logger.info(`[Server] SSRF Request Filter Whitelisting: ${config.ssrf.whitelist.join(',')}`)
  // Upload temp files (`tmp-*`) that an interrupted upload left behind.
  await sweepUploadTempFiles(join(config.metadataPath, 'tmp'))
  const sqlite = openSqlite(config)
  let shares: ShareRegistry | undefined
  try {
    assertSchemaVersion(sqlite, SERVER_VERSION)
    applyBaselineIfEmpty(sqlite, SERVER_VERSION)
    stampVersion(sqlite, SERVER_VERSION)
    const db = createDb(sqlite)
    const settings = new SettingsService({ db, config })
    await settings.load()
    // From here on the stored `logLevel` decides what is logged, read on every call.
    logger.useLevel(() => settings.serverSettings.logLevel)
    // Serializers read the title sorting prefixes like legacy reads `global.ServerSettings.sortingPrefixes`.
    useSortingPrefixes(() => settings.serverSettings.sortingPrefixes)
    const users = new UserService({ db })
    const libraries = new LibraryService({ db })
    const libraryItems = new LibraryItemService({ db, config, settings })
    const tokens = new TokenService({ config, db, settings, users })
    await tokens.init()
    const ports = opts.ports ?? noopPorts(config, settings)
    const feeds = new FeedCore({ db, ports })
    shares = new ShareRegistry({ db, ports })
    // Legacy `Server.js:204`: drop expired shares and schedule the rest before serving.
    await shares.init()
    const base: BaseDeps = { config, db, sqlite, settings, users, libraries, libraryItems, tokens, ports, feeds, shares, filterData: new FilterDataCache({ db }) }
    // Same object as `base`, so a bag that keeps `base` reads `areas` at request time (never while the bags are built).
    const deps: AppDeps = Object.assign(base, { areas: createAreas(base) })
    await initAreas(deps.areas)
    return deps
  } catch (error) {
    // Pending expiry timers must not fire against the closed DB.
    shares?.close()
    sqlite.close()
    throw error
  }
}
