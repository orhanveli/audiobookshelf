/** The parts of the `Trix` global that legacy `VueTrix.enableBreakParagraphOnReturn` changes (trix 1.3.1 and 2.x both have them). */
export interface TrixGlobal {
  config: { blockAttributes: Record<string, { tagName?: string; breakOnReturn?: boolean } | undefined> }
  Block: { prototype: { breaksOnReturn(): boolean | undefined } }
  LineBreakInsertion: { prototype: { shouldInsertBlockBreak(): boolean } }
}

interface BlockLike {
  getLastAttribute(): string | undefined
  hasAttributes(): boolean
  isListItem(): boolean
  isEmpty(): boolean
}

interface LineBreakInsertionLike {
  block: BlockLike
  startLocation: { offset: number }
  breaksOnReturn: boolean
  shouldBreakFormattedBlock(): boolean
}

/**
 * Port of legacy `VueTrix.enableBreakParagraphOnReturn`: `<p>` blocks, Enter breaks the paragraph (Shift+Enter a line).
 * Self-contained (no imports, no closures) so `client/scripts/trix-parity.ts` can run the same function in a browser page.
 */
export function enableBreakParagraphOnReturn(Trix: TrixGlobal): void {
  // Trix works with divs by default, we want paragraphs instead
  Trix.config.blockAttributes.default!.tagName = 'p'
  // Enable break paragraph on Enter (Shift + Enter will still create a line break)
  Trix.config.blockAttributes.default!.breakOnReturn = true
  // Hack to fix buggy paragraph breaks
  // Copied from https://github.com/basecamp/trix/issues/680#issuecomment-735742942
  // Trix 1 had `Trix.getBlockConfig(attr)`; it is `config.blockAttributes[attr]` in both versions.
  Trix.Block.prototype.breaksOnReturn = function (this: BlockLike) {
    const attr = this.getLastAttribute()
    const config = Trix.config.blockAttributes[attr ? attr : 'default']
    return config ? config.breakOnReturn : false
  }
  Trix.LineBreakInsertion.prototype.shouldInsertBlockBreak = function (this: LineBreakInsertionLike) {
    if (this.block.hasAttributes() && this.block.isListItem() && !this.block.isEmpty()) {
      return this.startLocation.offset > 0
    } else {
      return !this.shouldBreakFormattedBlock() ? this.breaksOnReturn : false
    }
  }
}
