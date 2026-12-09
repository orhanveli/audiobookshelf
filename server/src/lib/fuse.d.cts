// Legacy's vendored Fuse.js 7.1.0 basic build (`legacy/server/libs/fusejs`), copied unchanged as `server/src/lib/fuse.cjs`: the episode
// order `findMatchingEpisodesInFeed` answers comes from its scoring, so it stays the exact build legacy runs (no npm dependency).
// Only the options and results legacy uses are typed.
declare namespace Fuse {
  interface Options {
    ignoreDiacritics?: boolean
    threshold?: number
    keys?: Array<string | { name: string; weight?: number }>
  }
  interface Result<T> {
    item: T
    refIndex: number
  }
}
declare class Fuse<T> {
  constructor(list: readonly T[], options?: Fuse.Options)
  search(pattern: string): Array<Fuse.Result<T>>
}
export = Fuse
