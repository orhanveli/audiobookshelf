import { addDays, format, formatDistance, isDate } from 'date-fns'
import { useLanguage } from './i18n'

// Ports of legacy plugins/utils.js and plugins/init.client.js formatting helpers; date-fns uses the default locale set by setLanguageCode.

export function bytesPretty(bytes: number, decimals = 2): string {
  if (isNaN(bytes) || bytes == 0) return '0 Bytes'
  const k = 1000
  const dm = decimals < 0 ? 0 : decimals
  const sizes = ['Bytes', 'KB', 'MB', 'GB', 'TB', 'PB', 'EB', 'ZB', 'YB']
  const i = Math.floor(Math.log(bytes) / Math.log(k))
  return parseFloat((bytes / Math.pow(k, i)).toFixed(dm)) + ' ' + sizes[i]
}

export function elapsedPretty(seconds: number, useFullNames = false, useMilliseconds = false): string {
  if (useMilliseconds && seconds > 0 && seconds < 1) return `${Math.floor(seconds * 1000)} ms`
  if (seconds < 60) return `${Math.floor(seconds)} sec${useFullNames ? 'onds' : ''}`
  let minutes = Math.floor(seconds / 60)
  if (minutes < 70) return `${minutes} min${useFullNames ? `ute${minutes === 1 ? '' : 's'}` : ''}`
  const hours = Math.floor(minutes / 60)
  minutes -= hours * 60
  if (!minutes) return `${hours} ${useFullNames ? 'hours' : 'hr'}`
  return `${hours} ${useFullNames ? `hour${hours === 1 ? '' : 's'}` : 'hr'} ${minutes} ${useFullNames ? `minute${minutes === 1 ? '' : 's'}` : 'min'}`
}

interface DurationFormatLike {
  format(duration: Record<string, number>): string
}
type DurationFormatCtor = new (locale: string, opts: { style: 'long' | 'short' }) => DurationFormatLike

export function elapsedPrettyLocalized(seconds: number | null | undefined, useFullNames = false, useMilliseconds = false): string {
  if (seconds === null || seconds === undefined || isNaN(seconds)) return ''
  const DurationFormat = (Intl as unknown as { DurationFormat?: DurationFormatCtor }).DurationFormat
  if (!DurationFormat) return elapsedPretty(seconds, useFullNames, useMilliseconds)
  try {
    const df = new DurationFormat(useLanguage.getState().current, { style: useFullNames ? 'long' : 'short' })
    const duration: Record<string, number> = {}
    if (seconds < 60) {
      if (useMilliseconds && seconds < 1) duration.milliseconds = Math.floor(seconds * 1000)
      else duration.seconds = Math.floor(seconds)
    } else if (seconds < 3600) {
      duration.minutes = Math.floor(seconds / 60)
    } else if (seconds < 86400) {
      duration.hours = Math.floor(seconds / 3600)
      const minutes = Math.floor((seconds % 3600) / 60)
      if (minutes > 0) duration.minutes = minutes
    } else {
      duration.days = Math.floor(seconds / 86400)
      const hours = Math.floor((seconds % 86400) / 3600)
      if (hours > 0) duration.hours = hours
    }
    return df.format(duration)
  } catch {
    return elapsedPretty(seconds, useFullNames, useMilliseconds)
  }
}

export function secondsToTimestamp(seconds: number, includeMs = false, alwaysIncludeHours = false): string {
  if (!seconds) return alwaysIncludeHours ? '00:00:00' : '0:00'
  let _seconds = seconds
  let _minutes = Math.floor(seconds / 60)
  _seconds -= _minutes * 60
  const _hours = Math.floor(_minutes / 60)
  _minutes -= _hours * 60

  // Legacy subtracted the whole input from the remaining seconds, which broke the milliseconds past one minute (ledger row).
  const ms = seconds - Math.floor(seconds)
  _seconds = Math.floor(_seconds)

  const msString = includeMs ? '.' + ms.toFixed(3).split('.')[1] : ''
  if (alwaysIncludeHours) return `${_hours.toString().padStart(2, '0')}:${_minutes.toString().padStart(2, '0')}:${_seconds.toString().padStart(2, '0')}${msString}`
  if (!_hours) return `${_minutes}:${_seconds.toString().padStart(2, '0')}${msString}`
  return `${_hours}:${_minutes.toString().padStart(2, '0')}:${_seconds.toString().padStart(2, '0')}${msString}`
}

export function elapsedPrettyExtended(seconds: number | null | undefined, useDays = true, showSeconds = true): string {
  if (seconds === null || seconds === undefined || isNaN(seconds)) return ''
  seconds = Math.round(seconds)

  let minutes = Math.floor(seconds / 60)
  seconds -= minutes * 60
  let hours = Math.floor(minutes / 60)
  minutes -= hours * 60

  // Handle rollovers before days calculation
  if (minutes && seconds && !showSeconds) {
    if (seconds >= 30) minutes++
    if (minutes >= 60) {
      hours++
      minutes -= 60
    }
  }

  let days = 0
  if (useDays || Math.floor(hours / 24) >= 100) {
    days = Math.floor(hours / 24)
    hours -= days * 24
  }

  const strs: string[] = []
  if (days) strs.push(`${days}d`)
  if (hours) strs.push(`${hours}h`)
  if (minutes) strs.push(`${minutes}m`)
  if (seconds && showSeconds) strs.push(`${seconds}s`)
  return strs.join(' ')
}

export function formatDate(unixms: number | null | undefined, fnsFormat = 'MM/dd/yyyy HH:mm'): string {
  if (!unixms) return ''
  return format(unixms, fnsFormat)
}

export function formatJsDate(jsdate: Date | null | undefined, fnsFormat = 'MM/dd/yyyy HH:mm'): string {
  if (!jsdate || !isDate(jsdate)) return ''
  return format(jsdate, fnsFormat)
}

export function formatTime(unixms: number | null | undefined, fnsFormat = 'HH:mm'): string {
  if (!unixms) return ''
  return format(unixms, fnsFormat)
}

export function formatJsTime(jsdate: Date | null | undefined, fnsFormat = 'HH:mm'): string {
  if (!jsdate || !isDate(jsdate)) return ''
  return format(jsdate, fnsFormat)
}

export function formatDatetime(unixms: number | null | undefined, fnsDateFormat = 'MM/dd/yyyy', fnsTimeFormat = 'HH:mm'): string {
  if (!unixms) return ''
  return format(unixms, `${fnsDateFormat} ${fnsTimeFormat}`)
}

export function formatJsDatetime(jsdate: Date | null | undefined, fnsDateFormat = 'MM/dd/yyyy', fnsTimeFormat = 'HH:mm'): string {
  if (!jsdate || !isDate(jsdate)) return ''
  return format(jsdate, `${fnsDateFormat} ${fnsTimeFormat}`)
}

export function dateDistanceFromNow(unixms: number | null | undefined): string {
  if (!unixms) return ''
  return formatDistance(unixms, Date.now(), { addSuffix: true })
}

export function addDaysToToday(daysToAdd: number): Date | null {
  const date = addDays(new Date(), daysToAdd)
  return isDate(date) && !isNaN(date.valueOf()) ? date : null
}

export function addDaysToDate(jsdate: Date, daysToAdd: number): Date | null {
  const date = addDays(jsdate, daysToAdd)
  return isDate(date) && !isNaN(date.valueOf()) ? date : null
}
