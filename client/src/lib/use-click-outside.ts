import { useEffect, useRef, type RefObject } from 'react'

/** Legacy `v-click-outside`: calls `handler` for a `mousedown` (or `click`) on the document outside `ref`. */
export function useClickOutside(ref: RefObject<HTMLElement | null>, handler: (e: MouseEvent) => void, event: 'mousedown' | 'click' = 'mousedown'): void {
  const handlerRef = useRef(handler)
  handlerRef.current = handler
  useEffect(() => {
    const listener = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) handlerRef.current(e)
    }
    document.addEventListener(event, listener)
    return () => document.removeEventListener(event, listener)
  }, [ref, event])
}
