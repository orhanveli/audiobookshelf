import type { ContractCase } from '../src/types'
import { corsCases } from './cors'
import { systemCases } from './system'

// Tasks 8-9 add cases here.
export const cases: ContractCase[] = [...systemCases, ...corsCases]
