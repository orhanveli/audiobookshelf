import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { createAreas, initAreas } from './areas'
import type { BackgroundServices } from './background'
import type { AppDeps, BaseDeps } from './deps'
import type { AppConfig } from './config'
import { createDb } from './db'
import { applyBaselineIfEmpty, assertSchemaVersion, stampVersion } from './db/schema-version'
import { openSqlite } from './db/sqlite'
import { sweepUploadTempFiles } from './http/upload'
import { logger } from './lib/logger'
import { useSortingPrefixes } from './lib/sorting'
import { FfmpegRunner } from './media/ffmpeg'
import type { Plan3Ports } from './ports'
import type { PortContext } from './ports/context'
import { createPorts } from './ports/real'
import { SocketService } from './realtime/socket-service'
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
 * `opts.ports` replaces the real Plan 3 ports (tests pass `recordingPorts().ports`). Nothing long-running starts here: `index.ts`
 * starts `deps.background`.
 */
export async function buildDeps(config: AppConfig, opts: { ports?: Plan3Ports } = {}): Promise<AppDeps> {
  // Made here, not by the services that need them: without permission the start has to end before the database is changed.
  for (const folder of ['cache/covers', 'cache/images', 'cache/items', 'logs/daily', 'logs/scans']) mkdirSync(join(config.metadataPath, folder), { recursive: true })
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
    const filterData = new FilterDataCache({ db })
    let composed: AppDeps | undefined
    let activePorts: Plan3Ports | undefined
    const ctx: PortContext = {
      config,
      db,
      settings,
      users,
      libraries,
      libraryItems,
      tokens,
      filterData,
      ports: () => {
        if (!activePorts) throw new Error('ports read before buildDeps finished')
        return activePorts
      },
      deps: () => {
        if (!composed) throw new Error('deps read before buildDeps finished')
        return composed
      }
    }
    const real = createPorts(ctx)
    assertCoreServices(real.background)
    const ports = opts.ports ?? real.ports
    activePorts = ports
    const feeds = new FeedCore({ db, ports })
    shares = new ShareRegistry({ db, ports })
    // Legacy `Server.js:204`: drop expired shares and schedule the rest before serving.
    await shares.init()
    const base: BaseDeps = { config, db, sqlite, settings, users, libraries, libraryItems, tokens, ports, background: real.background, media: real.background.binaries, feeds, shares, filterData }
    // Same object as `base`, so a bag that keeps `base` reads `areas` at request time (never while the bags are built).
    const deps: AppDeps = Object.assign(base, { areas: createAreas(base) })
    composed = deps
    await initAreas(deps.areas)
    return deps
  } catch (error) {
    // Pending expiry timers must not fire against the closed DB.
    shares?.close()
    sqlite.close()
    throw error
  }
}

/** `binaries` and `sockets` are SH's own slots (no area replaces them): a wrong wiring fails start-up, not the first transcode or request. */
export function assertCoreServices(background: BackgroundServices): asserts background is BackgroundServices & { binaries: FfmpegRunner; sockets: SocketService } {
  if (!(background.binaries instanceof FfmpegRunner)) throw new Error('background.binaries must be the FfmpegRunner')
  if (!(background.sockets instanceof SocketService)) throw new Error('background.sockets must be the SocketService')
}
