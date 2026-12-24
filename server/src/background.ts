import { logger } from './lib/logger'

export interface BackgroundService {
  start(): Promise<void>
  stop(): Promise<void>
}

/** One slot per long-running service, in legacy `Server.init` / `start` order (`Server.js:171-221, 259-345`). */
export interface BackgroundServices {
  /** 1 MT: `PlaybackSessionManager.removeOrphanStreams`, and the unfinished backups (`<uuid>.partial`) of a crash. Start only: open streams end with `mediaTools`. */
  streams: BackgroundService
  /** 2 SH3: `FfmpegRunner`. */
  binaries: BackgroundService
  /** 3 BN: `BackupManager.init` (+ its schedule). */
  backups: BackgroundService
  /** 4 WC: `CronManager.init(libraries)`. */
  cron: BackgroundService
  /** 5 WC: `Watcher.initWatcher(libraries)`, or `[Server] Watcher is disabled`. */
  watcher: BackgroundService
  /** 6 SH2: after listen. */
  sockets: BackgroundService
  /** Stop only: SC2 (cancels running scans between items, P3-R16). */
  scan: BackgroundService
  /** Stop only: PD (kills the running download). */
  downloads: BackgroundService
  /** Stop only: MT (encodes, embeds, open streams). */
  mediaTools: BackgroundService
  /** Stop only: BN (pending sends dropped as legacy does on exit). */
  notifications: BackgroundService
}

/** A slot no area has filled yet: start and stop resolve at once. */
export const idleService: BackgroundService = { start: () => Promise.resolve(), stop: () => Promise.resolve() }

const START_ORDER = {
  beforeListen: ['streams', 'binaries', 'backups', 'cron', 'watcher'],
  afterListen: ['sockets']
} as const satisfies Record<string, ReadonlyArray<keyof BackgroundServices>>

// Legacy `Server.stop` closes the watcher, then the sockets; the rest had no stop in legacy (process exit). The slots of one step stop at the
// same time: each waits up to its own limit for running work, and one after the other these limits are longer than `SHUTDOWN_TIMEOUT_MS`.
const STOP_STEPS = [['watcher'], ['sockets'], ['scan', 'downloads', 'mediaTools', 'cron', 'backups', 'notifications'], ['binaries']] as const satisfies ReadonlyArray<ReadonlyArray<keyof BackgroundServices>>

/** `beforeListen`: streams, binaries, backups, cron, watcher in that order; `afterListen`: sockets. A failing start rejects (the server does not start, as in legacy). */
export async function startBackground(s: BackgroundServices, phase: 'beforeListen' | 'afterListen'): Promise<void> {
  for (const slot of START_ORDER[phase]) await s[slot].start()
}

/** Legacy `Server.stop` order first (watcher, sockets), then scan, downloads, mediaTools, cron, backups and notifications together, binaries last; each failure is logged with `logger.error` and the rest still stop. */
export async function stopBackground(s: BackgroundServices): Promise<void> {
  const stop = async (slot: keyof BackgroundServices) => {
    try {
      await s[slot].stop()
    } catch (error) {
      logger.error(`[Server] Failed to stop ${slot}`, error)
    }
  }
  for (const slots of STOP_STEPS) await Promise.all(slots.map(stop))
}
