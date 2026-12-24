import { accessSync, constants } from 'node:fs'
import { join } from 'node:path'
import { ConfigError, type AppConfig } from './config'
import { SchemaVersionError } from './db/schema-version'

const { R_OK, W_OK, X_OK } = constants

const isDenied = (path: string, mode: number): boolean => {
  try {
    accessSync(path, mode)
    return false
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EACCES'
  }
}

const isIn = (folder: string, path = ''): boolean => `${path}/`.startsWith(join(folder, '/'))

/** The path below /config or /metadata that the server may not use, when that is why `error` was thrown. */
function deniedPath(error: unknown, { configPath, metadataPath, dbPath }: AppConfig): string | undefined {
  for (let cause = error; cause instanceof Error; cause = cause.cause) {
    const { code, path } = cause as NodeJS.ErrnoException
    if (code === 'EACCES' && (isIn(configPath, path) || isIn(metadataPath, path))) return path
    // SQLite says only that it could not open or write its file.
    if (code?.startsWith('SQLITE_CANTOPEN') || code?.startsWith('SQLITE_READONLY')) return isDenied(configPath, R_OK | W_OK | X_OK) ? configPath : isDenied(dbPath, R_OK | W_OK) ? dbPath : undefined
  }
}

/** What to log when the start fails: one line where that tells the owner what to do, else the error with its stack. */
export function startFailure(error: unknown, config: AppConfig | undefined): unknown {
  if (error instanceof ConfigError || error instanceof SchemaVersionError) return `[Server] ${error.message}`
  const denied = config && deniedPath(error, config)
  if (!denied) return error
  return `[Server] permission denied: "${denied}". The server runs as user ${process.getuid?.()}:${process.getgid?.()}, which must be able to read and write everything in "${config.configPath}" and "${config.metadataPath}"`
}
