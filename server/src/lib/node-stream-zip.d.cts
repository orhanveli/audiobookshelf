// Legacy's vendored node-stream-zip (`legacy/server/libs/nodeStreamZip`), copied as `server/src/lib/node-stream-zip.cjs`:
// Plan 3's only zip reader (epub, cbz, backups; P3-R17), so entry name checks, CRC checks and error texts stay the ones legacy
// has. The error handling fixed there is marked `Changed` (porting/foundation.md). Only what callers use is typed.
import type { Readable } from 'node:stream'
declare namespace StreamZip {
  interface ZipEntry {
    /** Uncompressed bytes as the central directory says. No call unpacks more, so checking this first bounds the memory. */
    size: number
    isDirectory: boolean
  }
  /** Opens the file at once; an open failure rejects every method, `close()` included. */
  class async {
    constructor(config: { file: string })
    entries(): Promise<Record<string, ZipEntry>>
    entryData(name: string): Promise<Buffer>
    /** The unpacked bytes; an entry longer than its `size` is an error of the stream. */
    stream(name: string): Promise<Readable>
    /** A file goes to `outPath` itself; a directory entry (`dir/`) or null (everything) goes into the directory `outPath`. */
    extract(entry: string | null, outPath: string): Promise<unknown>
    close(): Promise<void>
  }
}
export = StreamZip
