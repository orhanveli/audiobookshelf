import { cn } from '@/lib/cn'
import './LoadingSpinner.css'

/** Legacy `widgets/LoadingSpinner.vue` (Load Awesome ball-spin-clockwise); `size` is one of `la-sm`, `la-lg`, `la-2x`, `la-3x`. */
export function LoadingSpinner({ size = 'la-sm', className }: { size?: string; className?: string }) {
  return (
    <div className={cn('la-ball-spin-clockwise', size, className)}>
      {Array.from({ length: 8 }, (_, i) => (
        <div key={i} />
      ))}
    </div>
  )
}
