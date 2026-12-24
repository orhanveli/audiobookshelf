declare const __ROUTER_BASE_PATH__: string

/** Normalised ROUTER_BASE_PATH, injected at build time by vite.config.ts (`''` or `/path`, no trailing slash). */
export const routerBasePath: string = __ROUTER_BASE_PATH__
export const CLIENT_VERSION = '2.39.0'
export const CHROMECAST_RECEIVER_ID = 'FD1F76C5'
export const isDev: boolean = import.meta.env.DEV
