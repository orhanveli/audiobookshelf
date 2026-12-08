import type { ReactNode } from 'react'
import { cn } from '@/lib/cn'

export type AlertType = 'error' | 'warning' | 'success' | 'info' | 'primary'

const wrapperClass: Record<AlertType, string> = {
  error: 'bg-error/5 border-error/60 text-error',
  warning: 'bg-warning/5 border-warning/60 text-warning',
  success: 'bg-success/5 border-success/60 text-success',
  info: 'bg-info/5 border-info/60 text-info',
  primary: 'bg-primary/5 border-primary/60 text-primary'
}

/** Legacy `widgets/Alert.vue`. */
export function Alert({ type = 'error', className, children }: { type?: AlertType; className?: string; children?: ReactNode }) {
  return (
    <div className={cn('w-full border rounded-lg flex items-center relative py-4 pl-16', wrapperClass[type], className)}>
      <div className="absolute top-0 left-4 h-full flex items-center">
        <span className="material-symbols text-2xl">{type === 'error' || type === 'warning' ? 'report' : 'info'}</span>
      </div>
      {children}
    </div>
  )
}
