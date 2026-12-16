import { EventEmitter } from 'node:events'
import { describe, expect, test } from 'bun:test'
import { createShutdown, installProcessHandlers } from '../src/shutdown'

const setup = (stop: () => Promise<void>, timeoutMs = 1000) => {
  const logs: string[] = []
  const errors: string[] = []
  const exits: number[] = []
  const shutdown = createShutdown({ stop, exit: (code) => void exits.push(code), log: (m) => void logs.push(m), logError: (m) => void errors.push(m), timeoutMs })
  return { shutdown, logs, errors, exits }
}
const never = () => new Promise<void>(() => {})

describe('createShutdown (legacy SIGINT handling, plus a stop timeout)', () => {
  test('stops, then exits 0', async () => {
    let stopped = false
    const { shutdown, logs, exits } = setup(async () => void (stopped = true))
    await shutdown('SIGINT')
    expect(stopped).toBe(true)
    expect(exits).toEqual([0])
    expect(logs).toEqual(['SIGINT received. Shutting down...', 'Server stopped. Exiting.'])
  })

  test('a second signal while stopping exits immediately, without waiting for stop', async () => {
    const { shutdown, logs, exits } = setup(never)
    void shutdown('SIGINT')
    await shutdown('SIGINT')
    expect(exits).toEqual([0])
    expect(logs).toEqual(['SIGINT received. Shutting down...', 'SIGINT received again. Exiting immediately.'])
  })

  test('a different second signal also forces the exit', async () => {
    const { shutdown, exits } = setup(never)
    void shutdown('SIGTERM')
    await shutdown('SIGINT')
    expect(exits).toEqual([0])
  })

  test('a stop that never finishes is cut off by the timeout, exit code 1', async () => {
    const { shutdown, logs, errors, exits } = setup(never, 20)
    void shutdown('SIGTERM')
    await Bun.sleep(80)
    expect(exits).toEqual([1])
    expect(errors).toEqual(['Shutdown timed out after 20ms. Exiting.']) // error level: survives a WARN/ERROR logLevel
    expect(logs.some((l) => l.includes('timed out'))).toBe(false)
  })

  test('a fast stop clears the timer, so no second exit follows', async () => {
    const { shutdown, exits } = setup(async () => {}, 20)
    await shutdown('SIGINT')
    await Bun.sleep(60)
    expect(exits).toEqual([0])
  })

  test('a stop that throws is logged and still exits, with code 1', async () => {
    const { shutdown, logs, errors, exits } = setup(async () => {
      throw new Error('boom')
    })
    await shutdown('SIGINT')
    expect(exits).toEqual([1])
    expect(errors.some((l) => l.startsWith('Shutdown failed:') && l.includes('boom'))).toBe(true)
    expect(logs.some((l) => l.includes('boom'))).toBe(false)
  })
})

describe('installProcessHandlers', () => {
  const setupProcess = () => {
    const proc = new EventEmitter()
    const logs: unknown[][] = []
    const exits: number[] = []
    const signals: string[] = []
    installProcessHandlers(proc, {
      shutdown: async (signal) => void signals.push(signal),
      log: (...args) => void logs.push(args),
      exit: (code) => void exits.push(code)
    })
    return { proc, logs, exits, signals }
  }

  test('SIGINT and SIGTERM run the shutdown with the signal name', () => {
    const { proc, signals } = setupProcess()
    proc.emit('SIGINT')
    proc.emit('SIGTERM')
    expect(signals).toEqual(['SIGINT', 'SIGTERM'])
  })

  test('an unhandled rejection is logged as fatal and exits 1 (legacy Server.js)', () => {
    const { proc, logs, exits } = setupProcess()
    proc.emit('unhandledRejection', new Error('nope'), Promise.resolve())
    expect(exits).toEqual([1])
    expect(logs[0]?.[0]).toBe('[Server] Unhandled rejection:')
    expect(logs[0]?.[1]).toBeInstanceOf(Error) // its own argument, so the logger keeps the stack multi-line
  })

  test('an uncaught exception is logged as fatal with its origin and exits 1 (legacy logs it, then Node crashes)', () => {
    const { proc, logs, exits } = setupProcess()
    proc.emit('uncaughtException', new Error('kaboom'), 'uncaughtException')
    expect(exits).toEqual([1])
    expect(logs[0]?.[0]).toBe('[Server] Uncaught exception origin: uncaughtException, error:')
    expect(logs[0]?.[1]).toBeInstanceOf(Error)
  })
})
