// Legacy objects/files/LibraryFile.js and AudioFile.js, as the JSON the database keeps.
import { basename, extname } from 'node:path'
import type { AudioFileObject, FileMetadataJson, LibraryFileObject } from '../db/json-types'
import type { MediaProbeData } from '../media/media-probe-data'
import { audioFileToJSON, libraryFileToJSON } from '../serializers/files'
import { getFileTimestampsWithIno } from './file-utils'

/** Legacy `new LibraryFile()` + `setDataFromPath(path, relPath)` + `toJSON()`. After a failed stat `ino` is undefined and the sizes and times are null. */
export async function libraryFileFromPath(path: string, relPath: string): Promise<LibraryFileObject> {
  const { ino, ...stats } = (await getFileTimestampsWithIno(path)) || { ino: undefined, size: null, mtimeMs: null, ctimeMs: null, birthtimeMs: null }
  const now = Date.now()
  const metadata = { filename: basename(relPath), ext: extname(relPath), path, relPath, ...stats } as FileMetadataJson
  return libraryFileToJSON({ ino: ino as string, metadata, isSupplementary: null, addedAt: now, updatedAt: now })
}

/**
 * Legacy `new AudioFile()` + `setDataFromProbe(libraryFile, probeData)` + `toJSON()`. `index` and the four track and disc numbers are
 * null: the caller sets them. ffprobe may leave the format, duration, time base and channels null too, as in legacy.
 */
export function audioFileFromProbe(libraryFile: LibraryFileObject, probeData: MediaProbeData): AudioFileObject {
  const now = Date.now()
  return audioFileToJSON({
    index: null as number | null,
    ino: libraryFile.ino || (null as string | null),
    metadata: libraryFile.metadata,
    addedAt: now,
    updatedAt: now,
    trackNumFromMeta: null,
    discNumFromMeta: null,
    trackNumFromFilename: null,
    discNumFromFilename: null,
    format: probeData.format,
    duration: probeData.duration,
    bitRate: probeData.bitRate || null,
    language: probeData.language,
    codec: probeData.codec,
    timeBase: probeData.timeBase,
    channels: probeData.channels,
    channelLayout: probeData.channelLayout,
    chapters: probeData.chapters,
    embeddedCoverArt: probeData.embeddedCoverArt,
    metaTags: probeData.audioMetaTags?.toJSON() ?? {}
  } as AudioFileObject)
}
