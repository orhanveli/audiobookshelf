// TypeScript port of `validate`, `pattern-validation.js` and `convert-expression` from legacy/server/libs/nodeCron (node-cron
// 3.x, ISC licence; `lib/cron.ts` builds `schedule` on them): the expression is normalised (names to
// numbers, ranges and steps expanded) and each of the six fields checked against its bounds. Quirks are kept on purpose:
// an expression with too few fields throws inside and is false, fields past the sixth are not checked.

const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december']
const SHORT_MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']
const WEEK_DAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday']
const SHORT_WEEK_DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat']

const replaceNames = (expression: string, names: string[], first: number): string =>
  names.reduce((acc, name, i) => acc.replace(new RegExp(name, 'gi'), String(i + first)), expression)

const ASTERISK_RANGES = ['0-59', '0-59', '0-23', '1-31', '1-12', '0-6']

// second, minute, hour, day of month, month, week day
const BOUNDS: Array<[number, number]> = [[0, 59], [0, 59], [0, 23], [1, 31], [1, 12], [0, 7]]

// Deviation from legacy (security fix): legacy expands `a-b` into a list before checking bounds, so `0-4000000000` hangs the
// process. An endpoint outside its field's bounds makes the expression invalid, which is the answer legacy reaches anyway,
// after the expansion. Fields past the sixth are not checked by legacy, so their ranges are not expanded.
// Second deviation (upstream #5453): a step directly after a range counts from the start of the range (`1-23/2` is 1,3,5), as the
// client's preview does; legacy keeps the values divisible by the step (2,4,6).
function convertRange(expression: string, field: number): string {
  if (field >= BOUNDS.length) return expression
  const [min, max] = BOUNDS[field]!
  const rangeRegEx = /(\d+)-(\d+)(?:\/(\d+)(?=,|$))?/
  let match = rangeRegEx.exec(expression)
  while (match !== null) {
    let first = parseInt(match[1]!)
    let last = parseInt(match[2]!)
    if (first < min || first > max || last < min || last > max) throw new Error(`range ${match[0]} is outside ${min}-${max}`)
    // Sunday is 7 at the end of a week-day range and 0 at its start (upstream #5453); legacy reads both as 0 (`fri-sun` is `0-5`).
    if (field === 5 && first === 7 && last !== 7) first = 0
    else if (field === 5 && last === 0 && first !== 0) last = 7
    if (first > last) [first, last] = [last, first]
    const step = match[3] === undefined ? 1 : parseInt(match[3], 10)
    const numbers: number[] = []
    // a step of 0 leaves nothing, which is invalid, as in legacy
    for (let i = first; step > 0 && i <= last; i += step) numbers.push(i)
    expression = expression.replace(new RegExp(match[0], 'i'), numbers.join())
    match = rangeRegEx.exec(expression)
  }
  return expression
}

function convertStep(expression: string): string {
  const match = /^(.+)\/(\w+)$/.exec(expression)
  if (match === null) return expression
  const baseDivider = match[2]!
  if (isNaN(baseDivider as unknown as number)) throw new Error(`${baseDivider} is not a valid step value`)
  const values = match[1]!.split(',')
  const divider = parseInt(baseDivider, 10)
  const stepValues: number[] = []
  // `<=` on purpose, as legacy: the last round reads past the end (NaN % n is NaN, never 0)
  for (let j = 0; j <= values.length; j++) {
    const value = parseInt(values[j]!, 10)
    if (value % divider === 0) stepValues.push(value)
  }
  return stepValues.join(',')
}

/** node-cron `convert-expression`: names to numbers, `*` to ranges, ranges and steps expanded, six fields. */
export function convertExpression(expression: string): string {
  let fields = expression.replace(/\s{2,}/g, ' ').trim().split(' ')
  if (fields.length === 5) fields = ['0', ...fields]
  fields[4] = replaceNames(replaceNames(fields[4]!, MONTHS, 1), SHORT_MONTHS, 1)
  fields[5] = replaceNames(replaceNames(fields[5]!, WEEK_DAYS, 0), SHORT_WEEK_DAYS, 0)
  // The first `*` as legacy, then every other list part that starts with one (`*/20,*/30`, upstream #5453); legacy leaves those.
  ASTERISK_RANGES.forEach((range, i) => (fields[i] = fields[i]!.replace('*', range).replace(/(?<=,)\*(?=[,/]|$)/g, range)))
  return fields
    .map(convertRange)
    // Week day 7 is Sunday. Third deviation (upstream #5453): legacy replaces the first 7 before the ranges are expanded (`1-7` is `1-0`).
    .map((field, i) => (i === 5 ? field.replace(/(?<![\d/])0*7(?!\d)/g, '0') : field))
    .map(convertStep)
    .map((field) => field.split(',').map((n) => parseInt(n)).join(','))
    .join(' ')
}

const validationRegex = /^(?:\d+|\*|\*\/\d+)$/

function isValidExpression(expression: string, min: number, max: number): boolean {
  for (const option of expression.split(',')) {
    const optionAsInt = parseInt(option, 10)
    if ((!Number.isNaN(optionAsInt) && (optionAsInt < min || optionAsInt > max)) || !validationRegex.test(option)) return false
  }
  return true
}

const FIELD_NAMES = ['second', 'minute', 'hour', 'day of month', 'month', 'week day']

/** node-cron `pattern-validation.js`: throws legacy's message (`61 is a invalid expression for second`) for an invalid expression. */
export function validatePattern(expression: string): void {
  if (typeof expression !== 'string') throw new TypeError('pattern must be a string!')
  const patterns = expression.split(' ')
  const executablePatterns = convertExpression(expression).split(' ')
  if (patterns.length === 5) patterns.unshift('0')
  BOUNDS.forEach(([min, max], i) => {
    if (!isValidExpression(executablePatterns[i]!, min, max)) throw new Error(`${patterns[i]} is a invalid expression for ${FIELD_NAMES[i]}`)
  })
}

/** node-cron `validate`: is this a cron expression legacy accepts (5 or 6 fields)? */
export function cronValidate(expression: string): boolean {
  try {
    validatePattern(expression)
    return true
  } catch {
    return false
  }
}
