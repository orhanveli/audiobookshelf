// Request-shaped values that services take as plain data, so services never import from `http/` (PORTING Conventions).
// The `http/` modules that produce them re-export these types.

/** One file of a multipart upload, streamed to a temp file by `receiveUpload` (`http/upload.ts`). */
export interface UploadedFile {
  name: string
  size: number
  mimetype: string
  tempFilePath: string
  /** Moves the temp file to `dest` (rename, copy + delete across devices); the parent folder must exist, as in legacy. */
  mv(dest: string): Promise<void>
}

/** One entry of a `zipResponse` (`http/zip.ts`): a file stored as `name`, or a folder's tree stored under `name`. */
export type ZipEntry = { path: string; name: string } | { dir: string; name: string }

/** Legacy `getRequestOrigin` (`http/host-prefix.ts`). */
export interface RequestOrigin {
  origin: string
  protocol: string
  host: string
}
