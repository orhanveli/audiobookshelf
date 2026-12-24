import type { VendoredMarked } from '@/vendor/marked/index.js'

// Set by the vendored marked UMD build when Vite dev serves it as an ES module (see vendor/marked/index.d.ts).
declare global {
  var marked: VendoredMarked | undefined
}

export {}
