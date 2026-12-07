import type { libraries, libraryFolders } from '../db/schema'

export type LibraryRow = typeof libraries.$inferSelect
export type LibraryFolderRow = typeof libraryFolders.$inferSelect

/** Legacy `LibraryFolder.toOldJSON`. */
function folderToOldJSON(folder: LibraryFolderRow) {
  return {
    id: folder.id,
    fullPath: folder.path,
    libraryId: folder.libraryId,
    addedAt: folder.createdAt.valueOf()
  }
}

/** Legacy `Library.toOldJSON`. Key order is part of the contract with clients and the parity suite. */
export function libraryToOldJSON(lib: LibraryRow, folders: LibraryFolderRow[]) {
  return {
    id: lib.id,
    name: lib.name,
    folders: folders.map(folderToOldJSON),
    displayOrder: lib.displayOrder,
    icon: lib.icon,
    mediaType: lib.mediaType,
    provider: lib.provider,
    settings: { ...(lib.settings as Record<string, unknown> | null) },
    lastScan: lib.lastScan?.valueOf() || null,
    lastScanVersion: lib.lastScanVersion,
    createdAt: lib.createdAt.valueOf(),
    lastUpdate: lib.updatedAt.valueOf()
  }
}

export type LibraryOldJSON = ReturnType<typeof libraryToOldJSON>
