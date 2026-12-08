import { asc, eq } from 'drizzle-orm'
import type { Db } from '../db'
import { libraries, libraryFolders, type LibraryFolderRow, type LibraryRow } from '../db/schema'

export type LibraryWithFolders = LibraryRow & { folders: LibraryFolderRow[] }

export class LibraryService {
  private readonly db: Db

  constructor({ db }: { db: Db }) {
    this.db = db
  }

  /** Legacy `Library.getAllWithFolders`: ordered by `displayOrder`. */
  async getAllWithFolders(): Promise<LibraryWithFolders[]> {
    const rows = await this.db.select().from(libraries).orderBy(asc(libraries.displayOrder))
    // Legacy's order is a query-planner effect (automatic index on libraryId, id), not a declared ORDER BY: by folder id.
    const folders = await this.db.select().from(libraryFolders).orderBy(asc(libraryFolders.id))
    return rows.map((lib) => ({ ...lib, folders: folders.filter((f) => f.libraryId === lib.id) }))
  }

  /** Legacy `Library.findByIdWithFolders`: folders in rowid order (no ORDER BY, no covering index there). */
  async findByIdWithFolders(id: string): Promise<LibraryWithFolders | null> {
    const lib = (await this.db.select().from(libraries).where(eq(libraries.id, id)).limit(1))[0]
    if (!lib) return null
    return { ...lib, folders: await this.db.select().from(libraryFolders).where(eq(libraryFolders.libraryId, id)) }
  }
}
