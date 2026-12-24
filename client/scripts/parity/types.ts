import type { Page } from '@playwright/test'

export type Actor = 'anon' | 'root' | 'admin' | 'user' | 'restricted' | 'guest'
export type App = 'legacy' | 'new'
export type ViewportName = 'desktop' | 'mobile'

/** One screen to compare. `path` is below the router base path and may carry a query. */
export interface ParityRoute {
  name: string
  path: string
  actor: Actor
  /** Runs after the page settles and before the screenshot (open a menu, scroll, …), once per app. `api`: origin and base path of the server behind the app. */
  prepare?: (page: Page, app: App, api: string) => Promise<void>
  /** Default: both. */
  viewports?: ViewportName[]
}

export const VIEWPORTS: Record<ViewportName, { width: number; height: number }> = {
  desktop: { width: 1440, height: 900 },
  mobile: { width: 390, height: 844 }
}

/** Chromium resolves no host name, so no page can reach the internet (the servers under test are on 127.0.0.1). */
export const LOCAL_ONLY_ARGS = ['--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1']
