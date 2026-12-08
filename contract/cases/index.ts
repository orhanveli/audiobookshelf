import path from 'node:path'
import type { ContractCase } from '../src/types'

/**
 * Every `<dir>/*.ts` (not `index.ts`, not the `pending/` subfolder) exports `cases: ContractCase[]`; file-name order, so
 * a case file is registered by existing. Cases in `pending/` are for routes that don't exist yet and are not run.
 */
export async function loadCases(dir: string): Promise<ContractCase[]> {
  const files = [...new Bun.Glob('*.ts').scanSync({ cwd: dir })].filter((f) => f !== 'index.ts').sort()
  const all: ContractCase[] = []
  for (const file of files) {
    const mod = (await import(path.join(dir, file))) as { cases?: ContractCase[] }
    if (!Array.isArray(mod.cases)) throw new Error(`${file} must export \`cases\` (an array of ContractCase)`)
    all.push(...mod.cases)
  }
  return all
}

export const cases: ContractCase[] = await loadCases(import.meta.dir)
