// libarchive.js 1.3.0 ships no types; the parts the comic reader uses (`main.js`, `src/compressed-file.js`).
declare module 'libarchive.js/main.js' {
  import type { CompressedFile } from 'libarchive.js/src/compressed-file.js'
  export interface FilesObject {
    [name: string]: CompressedFile | FilesObject
  }
  export class Archive {
    static init(options?: { workerUrl?: string }): { workerUrl: string }
    static open(file: Blob): Promise<Archive>
    getFilesObject(): Promise<FilesObject>
  }
}

declare module 'libarchive.js/src/compressed-file.js' {
  export class CompressedFile {
    readonly name: string
    readonly size: number
    extract(): Promise<File>
  }
}
