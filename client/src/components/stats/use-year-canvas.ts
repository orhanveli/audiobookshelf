import { useCallback, useEffect, useImperativeHandle, useRef, useState, type Ref } from 'react'
import { getString } from '@/lib/i18n'
import { shareCanvas } from '@/lib/year-in-review'
import { toast } from '@/lib/toast'

export interface YearCanvasHandle {
  refresh: () => void
  share: () => void
}

/**
 * The load-then-draw cycle the three legacy year-in-review components share: `init` loads the stats, draws, and
 * reports `processing` to the parent (`processing.sync`); `refresh`/`share` are exposed like the legacy refs.
 */
export function useYearCanvas<S>(opts: { load: () => Promise<S>; draw: (stats: S) => Promise<HTMLCanvasElement>; deps: unknown[]; filename: string; onProcessing: (processing: boolean) => void; ref?: Ref<YearCanvasHandle> }) {
  const [dataUrl, setDataUrl] = useState<string | null>(null)
  const canvas = useRef<HTMLCanvasElement | null>(null)
  const latest = useRef(opts)
  latest.current = opts

  const init = useCallback(async () => {
    const { load, draw, onProcessing } = latest.current
    onProcessing(true)
    const stats = await load().catch((err) => {
      console.error('Failed to load stats for year', err)
      toast.error(getString('ToastFailedToLoadData'))
      return null
    })
    if (stats) {
      canvas.current = await draw(stats)
      setDataUrl(canvas.current.toDataURL('png'))
    }
    latest.current.onProcessing(false)
  }, [])

  useImperativeHandle(opts.ref, () => ({ refresh: () => void init(), share: () => shareCanvas(canvas.current, latest.current.filename) }), [init])

  useEffect(() => {
    void init()
    // Reruns only when the caller's deps change; `init` reads the latest options through a ref.
  }, opts.deps)

  return dataUrl
}
