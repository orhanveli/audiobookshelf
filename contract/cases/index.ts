import path from 'node:path'
import type { ContractCase } from '../src/types'

/**
 * Every `<dir>/*.ts` (not `index.ts`, not the `pending/` subfolder) exports an array under `key`; file-name order, so a case file
 * is registered by existing. Cases in `pending/` are for routes that don't exist yet and are not run.
 */
export async function loadCaseFiles<T>(dir: string, key: 'cases' | 'socketCases'): Promise<T[]> {
  const files = [...new Bun.Glob('*.ts').scanSync({ cwd: dir })].filter((f) => f !== 'index.ts').sort()
  const all: T[] = []
  for (const file of files) {
    const mod = (await import(path.join(dir, file))) as Record<string, unknown>
    if (!Array.isArray(mod[key])) throw new Error(`${file} must export \`${key}\` (an array of ${key === 'cases' ? 'ContractCase' : 'SocketCase'})`)
    all.push(...(mod[key] as T[]))
  }
  return all
}

export const loadCases = (dir: string) => loadCaseFiles<ContractCase>(dir, 'cases')

export const cases: ContractCase[] = await loadCases(import.meta.dir)
