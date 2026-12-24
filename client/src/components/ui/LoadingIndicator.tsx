import type { ReactNode } from 'react'
import { cn } from '@/lib/cn'
import { useStrings } from '@/lib/i18n'
import './LoadingIndicator.css'

/** Legacy `ui/LoadingIndicator.vue`: four bouncing dots over `text` (default "Please wait..."), or over `children`. */
export function LoadingIndicator({ text, children, className }: { text?: string | null; children?: ReactNode; className?: string }) {
  const strings = useStrings()
  return (
    <div className={cn(children ? 'w-auto' : 'w-40', className)}>
      <div className="bg-bg border border-gray-500 py-2 px-5 rounded-lg flex items-center flex-col box-shadow-md">
        <div className="loader-dots block relative w-20 h-5 mt-2">
          <div className="absolute top-0 mt-1 w-3 h-3 rounded-full bg-green-500" />
          <div className="absolute top-0 mt-1 w-3 h-3 rounded-full bg-green-500" />
          <div className="absolute top-0 mt-1 w-3 h-3 rounded-full bg-green-500" />
          <div className="absolute top-0 mt-1 w-3 h-3 rounded-full bg-green-500" />
        </div>
        {children ?? <div className="text-gray-200 text-xs font-light mt-2 text-center">{text || strings.MessagePleaseWait}</div>}
      </div>
    </div>
  )
}
