import { format } from 'node:util'

/** Longest the whole stop may take, background services and in-flight requests together, before giving up and exiting 1. */
export const SHUTDOWN_TIMEOUT_MS = 10_000

export interface ShutdownDeps {
  /** Stop accepting requests and release resources. */
  stop: () => Promise<void>
  exit: (code: number) => void
  log: (message: string) => void
  /** Exit-1 paths (timeout, failed stop). Separate so a WARN/ERROR `logLevel` still shows why the process failed. */
  logError: (message: string) => void
  /** Upper bound for `stop` (legacy has none, so a stuck keep-alive connection could hang the process forever). */
  timeoutMs: number
}

/**
 * Legacy `initProcessEventListeners` SIGINT behaviour: the first signal stops the server and exits 0, a second
 * one exits immediately. Added on top of legacy: a timeout around `stop`, exit code 1 when it fails or times out.
 */
export function createShutdown({ stop, exit, log, logError, timeoutMs }: ShutdownDeps): (signal: string) => Promise<void> {
  let stopping = false
  return async (signal) => {
    if (stopping) {
      log(`${signal} received again. Exiting immediately.`)
      exit(0)
      return
    }
    stopping = true
    log(`${signal} received. Shutting down...`)
    const timer = setTimeout(() => {
      logError(`Shutdown timed out after ${timeoutMs}ms. Exiting.`)
      exit(1)
    }, timeoutMs)
    try {
      await stop()
    } catch (error) {
      clearTimeout(timer)
      logError(`Shutdown failed: ${format('%O', error)}`)
      exit(1)
      return
    }
    clearTimeout(timer)
    log('Server stopped. Exiting.')
    exit(0)
  }
}

interface ProcessLike {
  on(event: string, listener: (...args: any[]) => void): unknown
}

/**
 * SIGINT/SIGTERM shut down gracefully (legacy handles SIGINT only; SIGTERM is what `docker stop` sends).
 * Unhandled rejections are fatal, as in legacy. Legacy only *logs* an uncaught exception (uncaughtExceptionMonitor)
 * and lets Node crash with code 1; handling `uncaughtException` and exiting 1 ends the same way.
 */
export function installProcessHandlers(
  proc: ProcessLike,
  { shutdown, log, exit }: { shutdown: (signal: string) => Promise<void>; log: (...args: unknown[]) => void; exit: (code: number) => void }
): void {
  proc.on('SIGINT', () => void shutdown('SIGINT'))
  proc.on('SIGTERM', () => void shutdown('SIGTERM'))
  proc.on('unhandledRejection', (reason: unknown, promise: unknown) => {
    log('[Server] Unhandled rejection:', reason, '\npromise:', promise)
    exit(1)
  })
  proc.on('uncaughtException', (error: unknown, origin: string) => {
    log(`[Server] Uncaught exception origin: ${origin}, error:`, error)
    exit(1)
  })
}
