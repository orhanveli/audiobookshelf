import { access, lstat, readdir } from 'node:fs/promises'
import { isAbsolute, join, resolve } from 'node:path'
import { eq, inArray } from 'drizzle-orm'
import type { Db } from '../../db'
import { libraryFolders, libraryItems } from '../../db/schema'
import { logger } from '../../lib/logger'
import { lookupUploadDirectory } from '../../lib/upload-path'

const pathExists = (path: string) =>
  access(path).then(
    () => true,
    () => false
  )

/** The project root (legacy `global.appRoot`): the folder that holds `server/`, `client/` and `node_modules/`. */
// shortcut: derived from this source file's location, so only right when the server runs from source; a bundled build must pass its install root (`appRoot`).
export const APP_ROOT = resolve(import.meta.dir, '../../../..')

// Legacy hides these folders of its own project from the browser ("to be cleaner in Docker").
const EXCLUDED = ['node_modules', 'client', 'server', '.git', 'static', 'build', 'dist', 'metadata', 'config', 'sys', 'proc', '.devcontainer', '.nyc_output', '.github', '.vscode']

export interface DirectoryEntry {
  path: string
  dirname: string
  level: number
}

/** Legacy `FileSystemController` (Linux only: legacy's Windows drive listing is not ported). */
export class FilesystemService {
  private readonly excluded: string[]

  constructor(private readonly deps: { db: Db; appRoot?: string }) {
    this.excluded = EXCLUDED.map((dirname) => join(deps.appRoot ?? APP_ROOT, dirname))
  }

  /** Legacy `getPaths` validation: a `path` must be absolute and exist. */
  async isValidPath(path: string): Promise<boolean> {
    return isAbsolute(path) && (await pathExists(path))
  }

  /** Legacy `fileUtils.getDirectoriesInPath` (directories only, not followed through symlinks), minus the excluded folders. */
  async getDirectories(dirPath: string, level: number): Promise<DirectoryEntry[]> {
    let names: string[]
    try {
      // Node's readdir (libuv scandir) sorts names with strcmp, byte by byte; Bun's keeps the directory's own order.
      names = (await readdir(dirPath)).sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)))
    } catch (error) {
      logger.error('Failed to readdir', dirPath, error)
      return []
    }
    const dirs = await Promise.all(
      names.map(async (dirname) => {
        const fullPath = join(dirPath, dirname)
        const stat = await lstat(fullPath).catch((error) => {
          logger.debug(`Failed to lstat "${fullPath}"`, error)
          return null
        })
        return stat?.isDirectory() ? { path: fullPath, dirname, level } : null
      })
    )
    return dirs.filter((d): d is DirectoryEntry => !!d && !this.excluded.includes(d.path))
  }

  /** Legacy `libraryFolderModel.findOne({ where: { path } })`. */
  async findLibraryFolder(path: string): Promise<{ path: string; libraryId: string } | undefined> {
    return (await this.deps.db.select({ path: libraryFolders.path, libraryId: libraryFolders.libraryId }).from(libraryFolders).where(eq(libraryFolders.path, path)).limit(1))[0] as { path: string; libraryId: string } | undefined
  }

  /** Legacy `uploadPath.checkUploadDirectory`: the shared `lookupUploadDirectory` with this database's item lookup (exact path match, porting/items.md). */
  checkUploadDirectory(folderPath: string, directory: string): Promise<{ exists: boolean; libraryItemTitle?: string }> {
    return lookupUploadDirectory(folderPath, join(folderPath, directory), async (paths) => (await this.deps.db.select({ title: libraryItems.title }).from(libraryItems).where(inArray(libraryItems.path, paths)).limit(1))[0])
  }
}
