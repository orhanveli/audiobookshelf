import { describe, expect, test } from 'bun:test'
import { logs, makeApp, post, useTempDir } from '../auth/helpers'
import { Logger, LogLevel } from '../../src/lib/logger'

type Call = [method: string, ...args: unknown[]]
const make = (level: number | (() => number) = LogLevel.INFO) => {
  const calls: Call[] = []
  const out = Object.fromEntries(['log', 'debug', 'info', 'warn', 'error'].map((m) => [m, (...args: unknown[]) => void calls.push([m, ...args])])) as unknown as Console
  const logger = new Logger(typeof level === 'number' ? () => level : level, out, () => new Date(2026, 11, 8, 9, 5, 7, 42))
  return { logger, calls }
}

describe('Logger', () => {
  test('writes "[local timestamp] LEVEL:" first, then the arguments, like legacy (fail2ban/CrowdSec filters match this prefix)', () => {
    const { logger, calls } = make()
    logger.info('hello', 7)
    expect(calls).toEqual([['info', '[2026-12-08 09:05:07.042] INFO:', 'hello', 7]])
  })

  test.each([
    ['trace', 'debug', 'TRACE'],
    ['debug', 'debug', 'DEBUG'],
    ['info', 'info', 'INFO'],
    ['warn', 'warn', 'WARN'],
    ['error', 'error', 'ERROR'],
    ['fatal', 'error', 'FATAL']
  ] as const)('%s goes to console.%s as %s', (method, consoleMethod, label) => {
    const { logger, calls } = make(LogLevel.TRACE)
    logger[method]('x')
    expect(calls).toEqual([[consoleMethod, `[2026-12-08 09:05:07.042] ${label}:`, 'x']])
  })

  test('levels below the configured one are dropped; fatal always passes', () => {
    const { logger, calls } = make(LogLevel.ERROR)
    logger.trace('t')
    logger.debug('d')
    logger.info('i')
    logger.warn('w')
    logger.error('e')
    logger.fatal('f')
    expect(calls.map((c) => c[2])).toEqual(['e', 'f'])
    const all = make(LogLevel.FATAL + 1)
    all.logger.error('e')
    all.logger.fatal('f')
    expect(all.calls.map((c) => c[2])).toEqual(['f'])
  })

  test('raw writes the arguments alone to the given console method, at any level, with control characters cleaned, and reaches no sink', () => {
    const { logger, calls } = make(LogLevel.FATAL + 1)
    const sunk: unknown[] = []
    logger.addSink((entry) => sunk.push(entry))
    logger.raw('log', 'Re-Saved log file', 3)
    logger.raw('error', 'bad\nline')
    expect(calls).toEqual([
      ['log', 'Re-Saved log file', 3],
      ['error', 'bad line']
    ])
    expect(sunk).toEqual([])
  })

  test('the level is read on every call, so a settings change applies at once', () => {
    let level: number = LogLevel.INFO
    const { logger, calls } = make(() => level)
    logger.debug('before')
    level = LogLevel.DEBUG
    logger.debug('after')
    expect(calls.map((c) => c[2])).toEqual(['after'])
  })

  test('useLevel swaps the level source', () => {
    const { logger, calls } = make(LogLevel.ERROR)
    logger.useLevel(() => LogLevel.TRACE)
    logger.trace('now')
    expect(calls).toHaveLength(1)
  })

  test('control characters in string arguments become spaces, so client text cannot forge a log line', () => {
    const { logger, calls } = make()
    logger.warn('user "a\nERROR: forged\r\u0000\u001b[31m\u007f"')
    expect(calls[0]![2]).toBe('user "a ERROR: forged   [31m "')
  })

  test('non-string arguments are passed through untouched (an Error keeps its stack)', () => {
    const { logger, calls } = make()
    const error = new Error('boom\nsecond line')
    const object = { a: 'x\ny' }
    logger.error('failed:', error, object)
    expect(calls[0]!.slice(2)).toEqual(['failed:', error, object])
    expect(calls[0]![3]).toBe(error)
  })
})

describe('the stored logLevel', () => {
  useTempDir()

  test('buildDeps points the process logger at serverSettings.logLevel, read live', async () => {
    const { app, deps } = await makeApp({ env: { RATE_LIMIT_AUTH_MAX: '1' } })
    const hit = async () => {
      await post(app, '/login', { username: 'user', password: 'bad' })
      await post(app, '/login', { username: 'user', password: 'bad' })
    }
    const original = deps.settings.serverSettings.logLevel
    try {
      deps.settings.serverSettings.logLevel = LogLevel.ERROR
      await hit()
      expect(logs.error).toHaveBeenCalled() // failed logins are errors
      expect(logs.warn).not.toHaveBeenCalled() // the rate-limit warning is below the setting
      deps.settings.serverSettings.logLevel = LogLevel.WARN
      await post(app, '/login', { username: 'user', password: 'bad' })
      expect(logs.warn).toHaveBeenCalledTimes(1)
    } finally {
      deps.settings.serverSettings.logLevel = original
    }
  })
})
