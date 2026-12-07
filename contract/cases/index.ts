import type { ContractCase } from '../src/types'
import { authCases } from './auth'
import { corsCases } from './cors'
import { systemCases } from './system'

// Task 9 adds cases here.
export const cases: ContractCase[] = [...systemCases, ...corsCases, ...authCases]
