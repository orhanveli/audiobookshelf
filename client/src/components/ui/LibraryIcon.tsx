import { cn } from '@/lib/cn'
import { libraryIcons } from '@/lib/constants'

/** Legacy `ui/LibraryIcon.vue`: an absicons glyph, `audiobookshelf` for an unknown name. */
export function LibraryIcon({ icon = 'audiobookshelf', fontSize = 'text-lg', size = 5, className }: { icon?: string | null; fontSize?: string; size?: 5 | 6; className?: string }) {
  const iconToUse = icon && (libraryIcons as readonly string[]).includes(icon) ? icon : 'audiobookshelf'
  return (
    <div className={cn(size === 6 ? 'h-6 w-6 min-w-6' : 'h-5 w-5 min-w-5', fontSize, 'flex items-center justify-center', className)}>
      <span className={`abs-icons icon-${iconToUse}`} />
    </div>
  )
}
