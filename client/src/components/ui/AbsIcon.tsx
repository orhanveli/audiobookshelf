import { cn } from '@/lib/cn'

/** A glyph of the legacy absicons font (`<span class="abs-icons icon-name">`). */
export function AbsIcon({ name, className }: { name: string; className?: string }) {
  return <span aria-hidden="true" className={cn('abs-icons', `icon-${name}`, className)} />
}
