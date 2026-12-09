import type { Page } from '@playwright/test'

export type Actor = 'anon' | 'root' | 'admin' | 'user' | 'restricted' | 'guest'
export type App = 'legacy' | 'new'
export type ViewportName = 'desktop' | 'mobile'

/** One screen to compare. `path` is below the router base path and may carry a query. */
export interface ParityRoute {
  name: string
  path: string
  actor: Actor
  /** Runs after the page settles and before the screenshot (open a menu, scroll, …), once per app. */
  prepare?: (page: Page, app: App) => Promise<void>
  /** Default: both. */
  viewports?: ViewportName[]
}

export const VIEWPORTS: Record<ViewportName, { width: number; height: number }> = {
  desktop: { width: 1440, height: 900 },
  mobile: { width: 390, height: 844 }
}
