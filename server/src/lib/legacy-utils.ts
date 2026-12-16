// Generic helpers from legacy `server/utils/index.js` (and fs-extra), shared by every area that ports a route using them.
import { access } from 'node:fs/promises'

/** Legacy `isNullOrNaN` (`utils/index.js:53`). */
export const isNullOrNaN = (n: unknown): boolean => n === null || Number.isNaN(Number(n))

/** fs-extra `pathExists`: true for anything that exists, file or directory. */
export const pathExists = (path: string): Promise<boolean> => access(path).then(() => true, () => false)

/** Legacy `toNumber(val, fallback)` (`utils/index.js:168`). */
export const toNumber = (val: unknown, fallback: number | null = 0): number | null => (Number.isNaN(Number(val)) || val === null ? fallback : Number(val))

/** Legacy `isUUID` (`utils/index.js:249`): uuid@8.3.2 `validate` (versions 1-5 and the nil uuid). */
export const isUUID = (str: unknown): str is string => typeof str === 'string' && /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}|00000000-0000-0000-0000-000000000000)$/i.test(str)
