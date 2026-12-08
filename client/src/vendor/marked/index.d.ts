// Types for the vendored UMD build beside this file. Bundled for production or loaded by vitest it runs as CommonJS and
// exports `marked`; served as an ES module (Vite dev) it exports nothing and sets `globalThis.marked` (types/marked.d.ts).
export interface VendoredMarked {
  parse: (markdown: string, options?: { gfm?: boolean; breaks?: boolean }) => string
}

export declare const marked: VendoredMarked | undefined
