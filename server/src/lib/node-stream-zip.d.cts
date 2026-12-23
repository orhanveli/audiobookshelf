// Legacy's vendored node-stream-zip (`legacy/server/libs/nodeStreamZip`), copied unchanged as
// `server/src/lib/node-stream-zip.cjs`: Plan 3's only zip reader (epub, cbz, backups; P3-R17), so entry name checks,
// CRC checks and error texts stay the ones legacy has. Only what callers use is typed.
declare namespace StreamZip {
  interface ZipEntry {
    /** Uncompressed size in bytes. */
    size: number
    isDirectory: boolean
  }
  /** Opens the file at once; an open failure rejects every method, `close()` included. */
  class async {
    constructor(config: { file: string })
    entries(): Promise<Record<string, ZipEntry>>
    entryData(name: string): Promise<Buffer>
    /** A file goes to `outPath` itself; a directory entry (`dir/`) or null (everything) goes into the directory `outPath`. */
    extract(entry: string | null, outPath: string): Promise<unknown>
    close(): Promise<void>
  }
}
export = StreamZip
