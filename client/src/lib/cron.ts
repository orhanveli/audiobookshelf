import { CronExpressionParser } from 'cron-parser'
import { getDaysOfWeek, getString } from './i18n'

/** Port of legacy `$parseCronExpression`: a description for the presets and for `m h * * [weekdays]`, else `null`. */
export function parseCronExpression(expression: string | null | undefined): { description: string } | null {
  if (!expression) return null
  const pieces = expression.split(' ')
  if (pieces.length !== 5) return null

  const commonPatterns = [
    { text: getString('LabelIntervalEvery12Hours'), value: '0 */12 * * *' },
    { text: getString('LabelIntervalEvery6Hours'), value: '0 */6 * * *' },
    { text: getString('LabelIntervalEvery2Hours'), value: '0 */2 * * *' },
    { text: getString('LabelIntervalEveryHour'), value: '0 * * * *' },
    { text: getString('LabelIntervalEvery30Minutes'), value: '*/30 * * * *' },
    { text: getString('LabelIntervalEvery15Minutes'), value: '*/15 * * * *' },
    { text: getString('LabelIntervalEveryMinute'), value: '* * * * *' }
  ]
  const patternMatch = commonPatterns.find((p) => p.value === expression)
  if (patternMatch) return { description: patternMatch.text }

  // Legacy used isNaN on the strings: '' and whitespace count as numbers there too.
  const notNumber = (s: string) => isNaN(Number(s))
  if (notNumber(pieces[0]) || notNumber(pieces[1])) return null
  if (pieces[2] !== '*' || pieces[3] !== '*') return null
  if (pieces[4] !== '*' && pieces[4].split(',').some(notNumber)) return null

  const weekdays = getDaysOfWeek()
  let weekdayText = 'day'
  if (pieces[4] !== '*')
    weekdayText = pieces[4]
      .split(',')
      .map((p) => weekdays[Number(p)])
      .join(', ')

  return { description: getString('MessageScheduleRunEveryWeekdayAtTime', [weekdayText, `${pieces[1]}:${pieces[0].padStart(2, '0')}`]) }
}

export function getNextScheduledDate(expression: string): Date {
  return CronExpressionParser.parse(expression).next().toDate()
}
