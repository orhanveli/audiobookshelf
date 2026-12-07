import type { ContractCase } from '../src/types'
import { authCases } from './auth'
import { corsCases } from './cors'
import { libraryCases } from './libraries'
import { systemCases } from './system'

export const cases: ContractCase[] = [...systemCases, ...corsCases, ...authCases, ...libraryCases]
