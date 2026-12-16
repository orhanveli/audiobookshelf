import { cn } from '@/lib/cn'
import './RangeInput.css'

/** Legacy `ui/RangeInput.vue`: a styled range input followed by `value%`. */
export function RangeInput({ value, onChange, min, max, step, className }: { value: number | string; onChange: (value: number) => void; min?: number; max?: number; step?: number; className?: string }) {
  return (
    <div className={cn('inline-flex', className)}>
      <input className="abs-range-input" value={value} type="range" min={min} max={max} step={step} onChange={(e) => onChange(Number(e.target.value))} />
      <p className="text-sm ml-2">{value}%</p>
    </div>
  )
}
