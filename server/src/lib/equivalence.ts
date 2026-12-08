/**
 * Legacy `utils/areEquivalent` (without `numToString`, which no ported caller passes): `===`, both NaN, same Date time,
 * arrays element-wise, objects by their sorted own keys then values. Functions never reach it (JSON data only).
 */
export function areEquivalent(value1: unknown, value2: unknown): boolean {
  if (value1 === value2) return true
  if ((value1 && !value2) || (!value1 && value2)) return false
  if (typeof value1 !== typeof value2) return false
  if (typeof value1 === 'number') return isNaN(value1) && isNaN(value2 as number)
  if (typeof value1 !== 'object' || value1 === null || value2 === null) return false
  if (value1 instanceof Date) {
    if (!(value2 instanceof Date)) return false
    const a = +value1
    const b = +value2
    return a === b || (isNaN(a) && isNaN(b))
  }
  if (Array.isArray(value1)) {
    if (!Array.isArray(value2) || value1.length !== value2.length) return false
    return value1.every((v, i) => areEquivalent(v, value2[i]))
  }
  const keys1 = Object.keys(value1).sort()
  const keys2 = Object.keys(value2 as object).sort()
  if (keys1.length !== keys2.length || keys1.some((k, i) => k !== keys2[i])) return false
  return keys1.every((k) => areEquivalent((value1 as Record<string, unknown>)[k], (value2 as Record<string, unknown>)[k]))
}

/** Legacy `utils.copyValue`: a deep copy in which `undefined` and `''` become null. */
export function copyValue(val: unknown): unknown {
  if (val === undefined || val === '') return null
  if (!val || typeof val !== 'object') return val
  if (Array.isArray(val)) return val.map(copyValue)
  const final: Record<string, unknown> = {}
  for (const key in val) final[key] = copyValue((val as Record<string, unknown>)[key])
  return final
}
