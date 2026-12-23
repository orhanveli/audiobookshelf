export interface WatcherOptions {
  ignored?: RegExp
  renameDetection?: boolean
  renameTimeout?: number
  recursive?: boolean
  ignoreInitial?: boolean
  persistent?: boolean
}

export default class Watcher {
  constructor(paths: string[], options: WatcherOptions)
  on(event: 'add' | 'change' | 'unlink', fn: (path: string) => void): this
  on(event: 'rename', fn: (path: string, pathNext: string) => void): this
  on(event: 'error', fn: (error: unknown) => void): this
  on(event: 'ready' | 'close', fn: () => void): this
  close(): void
}
