/** Legacy `@click.stop.prevent` (and its `@mouseup` twin). */
export function stopAndPrevent(e: { stopPropagation(): void; preventDefault(): void }): void {
  e.stopPropagation()
  e.preventDefault()
}

/** A CSS length from a legacy size prop: numbers are pixels, strings pass through. */
export const px = (v: number | string): string => (typeof v === 'string' ? v : v + 'px')
