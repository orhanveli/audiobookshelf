/**
 * `validateSearch` for a route that reads legacy `$route.query` keys: keeps the listed keys that are strings (the app's
 * `parseSearch` never produces anything else) and drops the rest.
 */
export function searchKeys<K extends string>(...keys: K[]): (search: Record<string, unknown>) => Partial<Record<K, string>> {
  return (search) => {
    const out: Partial<Record<K, string>> = {}
    for (const key of keys) {
      const value = search[key]
      if (typeof value === 'string') out[key] = value
    }
    return out
  }
}
