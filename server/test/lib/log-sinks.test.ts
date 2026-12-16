import { describe, expect, test } from 'bun:test'
import { LogSinks, type LogEntry } from '../../src/lib/log-sinks'
import { Logger, LogLevel } from '../../src/lib/logger'

const silent = Object.fromEntries(['log', 'debug', 'info', 'warn', 'error'].map((m) => [m, () => {}])) as unknown as Console
const make = (level: number = LogLevel.INFO) => {
  const logger = new Logger(
    () => level,
    silent,
    () => new Date(2026, 11, 8, 9, 5, 7, 42)
  )
  return { logger, sinks: new LogSinks(logger) }
}
const listen = (sinks: LogSinks, id: string, level: number) => {
  const got: LogEntry[] = []
  sinks.addListener(id, level, (entry) => got.push(entry))
  return got
}
// Line number of the caller's next line.
const nextLine = () => Number(new Error().stack!.split('\n')[2]!.match(/:(\d+):\d+\)?$/)![1]) + 1

describe('LogSinks', () => {
  test('a listener at WARN receives WARN, ERROR and FATAL, not INFO', () => {
    const { logger, sinks } = make(LogLevel.TRACE)
    const got = listen(sinks, 's1', LogLevel.WARN)
    logger.info('i')
    logger.warn('w')
    logger.error('e')
    logger.fatal('f')
    expect(got.map((e) => [e.levelName, e.level, e.message])).toEqual([
      ['WARN', LogLevel.WARN, 'w'],
      ['ERROR', LogLevel.ERROR, 'e'],
      ['FATAL', LogLevel.FATAL, 'f']
    ])
  })

  test('a call below the global level reaches no sink, the listener and file alike', () => {
    const { logger, sinks } = make(LogLevel.ERROR)
    const got = listen(sinks, 's1', LogLevel.TRACE)
    const file: LogEntry[] = []
    sinks.useFile((entry) => file.push(entry))
    logger.warn('w')
    logger.info('i')
    expect(got).toEqual([])
    expect(file).toEqual([])
  })

  test('FATAL always passes: above the global level and above a NOTE listener', () => {
    const { logger, sinks } = make(LogLevel.NOTE)
    const got = listen(sinks, 's1', LogLevel.NOTE)
    logger.error('e')
    logger.fatal('f')
    logger.note('n')
    expect(got.map((e) => e.message)).toEqual(['f', 'n'])
  })

  test('removeListener stops delivery; adding the same socket again replaces its level', () => {
    const { logger, sinks } = make(LogLevel.TRACE)
    const first = listen(sinks, 's1', LogLevel.TRACE)
    const second = listen(sinks, 's1', LogLevel.ERROR)
    logger.info('i')
    logger.error('e')
    sinks.removeListener('s1')
    logger.error('after')
    expect(first).toEqual([])
    expect(second.map((e) => e.message)).toEqual(['e'])
  })

  test('entry: console timestamp, caller file:line, arguments joined with non-strings through util.inspect', () => {
    const { logger, sinks } = make()
    const got = listen(sinks, 's1', LogLevel.TRACE)
    const line = nextLine()
    logger.info('[Tag]', 'a\nb', 5, { x: [1] }, null)
    expect(got).toEqual([{ timestamp: '2026-12-08 09:05:07.042', source: `log-sinks.test.ts:${line}`, message: '[Tag] a\nb 5 { x: [ 1 ] } null', levelName: 'INFO', level: LogLevel.INFO }])
  })

  test('entries logged before a file sink is attached are written once it is; a newer file sink replaces the older one', () => {
    const { logger, sinks } = make()
    logger.info('early')
    const first: string[] = []
    sinks.useFile((entry) => first.push(entry.message))
    logger.info('later')
    const second: string[] = []
    sinks.useFile((entry) => second.push(entry.message))
    logger.info('last')
    expect(first).toEqual(['early', 'later'])
    expect(second).toEqual(['last'])
  })
})
