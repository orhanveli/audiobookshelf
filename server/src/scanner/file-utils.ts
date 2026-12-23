// Legacy utils/fileUtils.js, the parts the scanner uses, with libs/recursiveReaddirAsync as `recurseFiles` runs it. `filePathToPOSIX`
// only changes Windows paths and is left out.
import { isUtf8 } from 'node:buffer'
import { readdir, readFile, realpath, stat } from 'node:fs/promises'
import { basename, dirname, extname } from 'node:path'
import { shouldIgnoreFile } from '../lib/file-ignore'
import { logger } from '../lib/logger'
import type { PendingFileUpdate } from '../ports'

export interface FilePathItem {
  /** File name, "audiofile.m4b" */
  name: string
  /** Path inside the library folder, "Author/Book/audiofile.m4b" */
  path: string
  /** `path` without the file name, "Author/Book"; '' in the folder root */
  reldirpath: string
  /** "/audiobooks/Author/Book/audiofile.m4b" */
  fullpath: string
  /** ".m4b" */
  extension: string
  /** 0 for a file in the folder root */
  deep: number
}

/** False when the stat fails (logged). `ino` is a string: it can be larger than a safe integer. */
export async function getFileTimestampsWithIno(path: string): Promise<{ size: number; mtimeMs: number; ctimeMs: number; birthtimeMs: number; ino: string } | false> {
  try {
    const stats = await stat(path, { bigint: true })
    return { size: Number(stats.size), mtimeMs: Number(stats.mtimeMs), ctimeMs: Number(stats.ctimeMs), birthtimeMs: Number(stats.birthtimeMs), ino: String(stats.ino) }
  } catch (err) {
    logger.error(`[fileUtils] Failed to getFileTimestampsWithIno for path "${path}"`, err)
    return false
  }
}

export async function getIno(path: string): Promise<string | null> {
  try {
    return String((await stat(path, { bigint: true })).ino)
  } catch (err) {
    logger.warn(`[Utils] Failed to get ino for path "${path}"`, err)
    return null
  }
}

/** Nothing is at this path; false when that cannot be told. */
export const isGone = (path: string): Promise<boolean> =>
  stat(path).then(
    () => false,
    (error: NodeJS.ErrnoException) => error.code === 'ENOENT'
  )

/** False for the empty folder that a share leaves when it is not mounted. */
export const holdsFiles = async (path: string): Promise<boolean> => (await readdir(path).catch(() => [])).length > 0

/** The file as text; '' when it cannot be read (logged). */
export async function readTextFile(path: string): Promise<string> {
  try {
    return await readFile(path, 'utf8')
  } catch (error) {
    logger.error(`[FileUtils] ReadTextFile error ${error}`)
    return ''
  }
}

/** As `readTextFile`, but a file that is not valid UTF-8 is read as windows-1252 (ISO-8859-1 and more), which older Windows programs write. */
export async function readNfoFile(path: string): Promise<string> {
  try {
    const bytes = await readFile(path)
    return new TextDecoder(isUtf8(bytes) ? 'utf-8' : 'windows-1252').decode(bytes)
  } catch (error) {
    logger.error(`[FileUtils] ReadTextFile error ${error}`)
    return ''
  }
}

export interface UnreadPath {
  /** As `FilePathItem.path`; '' for the scanned folder itself */
  path: string
  error: NodeJS.ErrnoException
}

export interface FolderListing {
  files: FilePathItem[]
  /** Folders, and entries that may be folders, that could not be read: nothing is known about the files at or below these paths. */
  unread: UnreadPath[]
}

interface ListedFile {
  name: string
  /** The real path of the folder it was found in. */
  dir: string
  fullname: string
  deep: number
  error?: NodeJS.ErrnoException
}

/** File system calls at a time: on a network mount each one is a round trip. */
const MAX_CALLS = 16

/** Runs the calls it is given, at most `max` at a time. */
function limitCalls(max: number) {
  let running = 0
  const waiting: Array<() => void> = []
  return async <T>(call: () => Promise<T>): Promise<T> => {
    if (running < max) running++
    else await new Promise<void>((resolve) => waiting.push(resolve))
    try {
      return await call()
    } finally {
      const next = waiting.shift()
      if (next) next() // takes over the place
      else running--
    }
  }
}

/** The entry is gone, or a symlink that leads nowhere. Any other error leaves open what is there. */
const isGoneError = ({ code }: NodeJS.ErrnoException): boolean => code === 'ENOENT' || code === 'ENOTDIR' || code === 'ELOOP'

/**
 * recursiveReaddirAsync's `list`: the files of `path` in byte order, then those of its folders, last folder first. Symlinks are followed,
 * but not to a folder the walk is in. An entry that cannot be stat'ed, or a folder that cannot be listed, carries its `error`. Rejects when
 * `path` cannot be read.
 */
async function listFiles(path: string, limit: ReturnType<typeof limitCalls>, parents: string[] = []): Promise<ListedFile[]> {
  const dir = await limit(() => realpath(path)).catch(() => path)
  if (parents.includes(dir)) return []
  // Node's readdir (libuv scandir) sorts names byte by byte; Bun's keeps the directory's own order.
  const names = (await limit(() => readdir(dir))).sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)))
  const entries = await Promise.all(
    names.map(async (name): Promise<ListedFile | ListedFile[]> => {
      const file: ListedFile = { name, dir, fullname: dir + (dir.endsWith('/') ? '' : '/') + name, deep: parents.length }
      try {
        if (!(await limit(() => stat(file.fullname))).isDirectory()) return file
      } catch (error) {
        return { ...file, error: error as NodeJS.ErrnoException }
      }
      return listFiles(file.fullname, limit, [...parents, dir]).catch((error) => (isGoneError(error) ? [] : { ...file, error }))
    })
  )
  const nested = entries.filter((entry) => Array.isArray(entry)).reverse()
  return [...entries.flatMap((entry) => (Array.isArray(entry) ? [] : [entry])), ...nested.flat()]
}

/** Every file below `path` that is not ignored, least deep first, and what could not be read. Paths are relative to `relPathToReplace` (default `path`). */
export async function recurseFiles(path: string, relPathToReplace: string | null = null): Promise<FolderListing> {
  if (!path.endsWith('/')) path += '/'
  const base = !relPathToReplace ? path : relPathToReplace.endsWith('/') ? relPathToReplace : relPathToReplace + '/'

  let list: ListedFile[]
  try {
    list = await listFiles(path, limitCalls(MAX_CALLS))
  } catch (error) {
    logger.error('[fileUtils] Recurse files error', error)
    return { files: [], unread: [{ path: '', error: error as NodeJS.ErrnoException }] }
  }

  const directoriesToIgnore = new Set<string>()
  const isInIgnoredDirectory = (fullname: string) => [...directoriesToIgnore].some((directory) => fullname.startsWith(directory + '/'))
  const files = list
    .filter((item) => {
      if (item.error) {
        if (isGoneError(item.error)) logger.error(`[fileUtils] Recurse files file "${item.fullname}" has error`, item.error)
        return false
      }
      const relpath = item.fullname.replace(base, '')
      const reldirname = dirname(relpath)
      const directory = dirname(item.fullname)
      // A file named ".ignore" hides its directory (not the scanned folder itself).
      if (item.name === '.ignore' && reldirname !== '.' && !directoriesToIgnore.has(directory)) {
        logger.debug(`[fileUtils] .ignore found - ignoring directory "${reldirname}"`)
        directoriesToIgnore.add(directory)
        return false
      }
      const shouldIgnore = shouldIgnoreFile(relpath)
      if (shouldIgnore) logger.debug(`[fileUtils] Ignoring ${shouldIgnore} - "${relpath}"`)
      return !shouldIgnore
    })
    .filter((item) => {
      if (!isInIgnoredDirectory(item.fullname)) return true
      logger.debug(`[fileUtils] Ignoring path in dir with .ignore "${item.fullname}"`)
      return false
    })
    .map((item) => ({
      name: item.name,
      path: item.fullname.replace(base, ''),
      reldirpath: item.dir + '/' === base ? '' : item.dir.replace(base, ''),
      fullpath: item.fullname,
      extension: extname(item.name).toLowerCase(),
      deep: item.deep
    }))
    .sort((a, b) => a.deep - b.deep)

  const unread: UnreadPath[] = []
  for (const { fullname, error } of list) {
    const relpath = fullname.replace(base, '')
    if (!error || isGoneError(error) || shouldIgnoreFile(relpath) || isInIgnoredDirectory(fullname)) continue
    logger.error(`[fileUtils] Recurse files could not read "${fullname}"`, error)
    unread.push({ path: relpath, error })
  }
  return { files, unread }
}

export function getFilePathItemFromFileUpdate(update: Pick<PendingFileUpdate, 'path' | 'relPath'>): FilePathItem {
  const relPath = update.relPath.startsWith('/') ? update.relPath.slice(1) : update.relPath
  const directory = dirname(relPath)
  return {
    name: basename(relPath),
    path: relPath,
    reldirpath: directory === '.' ? '' : directory,
    fullpath: update.path,
    extension: extname(relPath),
    deep: relPath.split('/').length - 1
  }
}
