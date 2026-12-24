import { cn } from '@/lib/cn'

/** A Material Symbols glyph, as legacy `<span class="material-symbols [fill]">name</span>`. */
export function Icon({ name, fill, className }: { name: string; fill?: boolean; className?: string }) {
  return (
    <span aria-hidden="true" className={cn('material-symbols', fill && 'fill', className)}>
      {name}
    </span>
  )
}
