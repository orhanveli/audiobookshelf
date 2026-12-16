import { useEffect, type ReactNode } from 'react'

/** Legacy `layouts/blank.vue` (login, share and error pages): no app bar, `no-bars` body class for the toast offsets. */
export function BlankLayout({ children }: { children: ReactNode }) {
  useEffect(() => {
    document.body.classList.remove('app-bar', 'app-bar-and-toolbar')
    document.body.classList.add('no-bars')
  }, [])
  return <div className="text-white max-h-screen h-screen overflow-hidden bg-bg">{children}</div>
}
