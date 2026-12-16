import { loadCaseFiles } from '../cases/index'
import type { SocketCase } from '../src/types'

/** Every `sockets/*.ts` but this one exports `socketCases: SocketCase[]` (README, Socket cases). */
export const socketCases: SocketCase[] = await loadCaseFiles<SocketCase>(import.meta.dir, 'socketCases')
