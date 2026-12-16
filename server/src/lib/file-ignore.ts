import { stat } from 'node:fs/promises'
import { basename, extname } from 'node:path'
import { logger } from './logger'

// Vendor specific hidden directories: ignored when the string appears anywhere in the path.
const includeAnywhereIgnore = ['@eaDir']
const extensionIgnores = ['.part', '.tmp', '.crdownload', '.download', '.bak', '.old', '.temp', '.tempfile', '.tempfile~']

/** Legacy `fileUtils.shouldIgnoreFile` (`:151-177`): 'dotfile' | 'dotpath' | '@eaDir directory' | '<ext> file', or null. */
export function shouldIgnoreFile(path: string): string | null {
  if (basename(path).startsWith('.')) return 'dotfile'
  if (path.split('/').find((p) => p.startsWith('.'))) return 'dotpath'
  const filteredInclude = includeAnywhereIgnore.filter((str) => path.includes(str))
  if (filteredInclude.length) return `${filteredInclude[0]} directory`
  // The reason keeps the extension's original case, as legacy.
  if (extensionIgnores.includes(extname(path).toLowerCase())) return `${extname(path)} file`
  return null
}

/** Legacy `fileUtils.getFileMTimeMs` (`:94-101`): `stat` mtimeMs or 0; on error logs `[fileUtils] Failed to getFileMtimeMs` with the error and answers 0. */
export async function getFileMTimeMs(path: string): Promise<number> {
  try {
    return (await stat(path)).mtimeMs || 0
  } catch (err) {
    logger.error(`[fileUtils] Failed to getFileMtimeMs`, err)
    return 0
  }
}
