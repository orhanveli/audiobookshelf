// Legacy objects/files/LibraryFile.js, as the JSON the database keeps.
import { basename, extname } from 'node:path'
import type { FileMetadataJson, LibraryFileObject } from '../db/json-types'
import { libraryFileToJSON } from '../serializers/files'
import { getFileTimestampsWithIno } from './file-utils'

/** Legacy `new LibraryFile()` + `setDataFromPath(path, relPath)` + `toJSON()`. After a failed stat `ino` is undefined and the sizes and times are null. */
export async function libraryFileFromPath(path: string, relPath: string): Promise<LibraryFileObject> {
  const { ino, ...stats } = (await getFileTimestampsWithIno(path)) || { ino: undefined, size: null, mtimeMs: null, ctimeMs: null, birthtimeMs: null }
  const now = Date.now()
  const metadata = { filename: basename(relPath), ext: extname(relPath), path, relPath, ...stats } as FileMetadataJson
  return libraryFileToJSON({ ino: ino as string, metadata, isSupplementary: null, addedAt: now, updatedAt: now })
}
