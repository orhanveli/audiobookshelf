// The vendored marked UMD build (legacy `static/libs/marked`) sets `globalThis.marked` when imported as a module.
declare module '@/vendor/marked/index.js' {}

declare global {
  var marked: { parse: (markdown: string, options?: { gfm?: boolean; breaks?: boolean }) => string }
}

export {}
