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

interface ListedFile {
  name: string
  /** The real path of the folder it was found in. */
  dir: string
  fullname: string
  deep: number
  error?: unknown
}

/**
 * recursiveReaddirAsync's `list`: the files of `path` in byte order, then those of its folders, last folder first. Symlinks are followed;
 * a file that cannot be stat'ed carries its `error`; a folder below `path` that cannot be read is left out.
 */
async function listFiles(path: string, deep = 0): Promise<ListedFile[]> {
  const dir = await realpath(path).catch(() => path)
  // Node's readdir (libuv scandir) sorts names byte by byte; Bun's keeps the directory's own order.
  const names = (await readdir(dir)).sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)))
  const files: ListedFile[] = []
  let nested: ListedFile[] = []
  for (const name of names.reverse()) {
    const file: ListedFile = { name, dir, fullname: dir + (dir.endsWith('/') ? '' : '/') + name, deep }
    try {
      if ((await stat(file.fullname)).isDirectory()) {
        nested = nested.concat(await listFiles(file.fullname, deep + 1).catch(() => []))
        continue
      }
    } catch (error) {
      file.error = error
    }
    files.push(file)
  }
  return files.reverse().concat(nested)
}

/** Every file below `path` that is not ignored, least deep first. Paths are relative to `relPathToReplace` (default `path`). */
export async function recurseFiles(path: string, relPathToReplace: string | null = null): Promise<FilePathItem[]> {
  if (!path.endsWith('/')) path += '/'
  const base = !relPathToReplace ? path : relPathToReplace.endsWith('/') ? relPathToReplace : relPathToReplace + '/'

  let list: ListedFile[]
  try {
    list = await listFiles(path)
  } catch (error) {
    logger.error('[fileUtils] Recurse files error', error)
    return []
  }

  const directoriesToIgnore = new Set<string>()
  return list
    .filter((item) => {
      if (item.error) {
        logger.error(`[fileUtils] Recurse files file "${item.fullname}" has error`, item.error)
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
      if (![...directoriesToIgnore].some((directory) => item.fullname.startsWith(directory + '/'))) return true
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
}

export function getFilePathItemFromFileUpdate(update: PendingFileUpdate): FilePathItem {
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
