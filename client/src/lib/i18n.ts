import { setDefaultOptions, type Locale } from 'date-fns'
// shortcut: bundles every date-fns locale like legacy did; switch to per-locale dynamic imports if bundle size matters.
import * as dateFnsLocales from 'date-fns/locale'
import { create } from 'zustand'
import enUs from '../strings/en-us.json'

// Port of legacy plugins/i18n.js. Strings are lazy-loaded per language; en-us is bundled.

export type StringKey = keyof typeof enUs
export type Strings = Record<StringKey, string>

const defaultCode = 'en-us'

export const languageCodeMap: Record<string, { label: string; dateFnsLocale: string }> = {
  ar: { label: 'عربي', dateFnsLocale: 'ar' },
  be: { label: 'Беларуская', dateFnsLocale: 'be' },
  bg: { label: 'Български', dateFnsLocale: 'bg' },
  bn: { label: 'বাংলা', dateFnsLocale: 'bn' },
  ca: { label: 'Català', dateFnsLocale: 'ca' },
  cs: { label: 'Čeština', dateFnsLocale: 'cs' },
  da: { label: 'Dansk', dateFnsLocale: 'da' },
  de: { label: 'Deutsch', dateFnsLocale: 'de' },
  'en-us': { label: 'English', dateFnsLocale: 'enUS' },
  es: { label: 'Español', dateFnsLocale: 'es' },
  et: { label: 'Eesti', dateFnsLocale: 'et' },
  fi: { label: 'Suomi', dateFnsLocale: 'fi' },
  fr: { label: 'Français', dateFnsLocale: 'fr' },
  he: { label: 'עברית', dateFnsLocale: 'he' },
  hr: { label: 'Hrvatski', dateFnsLocale: 'hr' },
  it: { label: 'Italiano', dateFnsLocale: 'it' },
  ja: { label: '日本語', dateFnsLocale: 'ja' },
  lt: { label: 'Lietuvių', dateFnsLocale: 'lt' },
  hu: { label: 'Magyar', dateFnsLocale: 'hu' },
  ko: { label: '한국어', dateFnsLocale: 'ko' },
  nl: { label: 'Nederlands', dateFnsLocale: 'nl' },
  no: { label: 'Norsk', dateFnsLocale: 'no' },
  pl: { label: 'Polski', dateFnsLocale: 'pl' },
  'pt-br': { label: 'Português (Brasil)', dateFnsLocale: 'ptBR' },
  ru: { label: 'Русский', dateFnsLocale: 'ru' },
  sk: { label: 'Slovenčina', dateFnsLocale: 'sk' },
  sl: { label: 'Slovenščina', dateFnsLocale: 'sl' },
  sv: { label: 'Svenska', dateFnsLocale: 'sv' },
  tr: { label: 'Türkçe', dateFnsLocale: 'tr' },
  uk: { label: 'Українська', dateFnsLocale: 'uk' },
  'vi-vn': { label: 'Tiếng Việt', dateFnsLocale: 'vi' },
  'zh-cn': { label: '简体中文 (Simplified Chinese)', dateFnsLocale: 'zhCN' },
  'zh-tw': { label: '正體中文 (Traditional Chinese)', dateFnsLocale: 'zhTW' }
}

export const languageCodeOptions = Object.keys(languageCodeMap).map((code) => ({ text: languageCodeMap[code].label, value: code }))

// iTunes search API uses ISO 3166 country codes: https://en.wikipedia.org/wiki/ISO_3166-1_alpha-2
const podcastSearchRegionMap: Record<string, { label: string }> = {
  au: { label: 'Australia' },
  br: { label: 'Brasil' },
  be: { label: 'België / Belgique / Belgien' },
  by: { label: 'Беларусь' },
  cz: { label: 'Česko' },
  dk: { label: 'Danmark' },
  de: { label: 'Deutschland' },
  ee: { label: 'Eesti' },
  es: { label: 'España / Espanya / Espainia' },
  fr: { label: 'France' },
  hr: { label: 'Hrvatska' },
  il: { label: 'ישראל / إسرائيل' },
  it: { label: 'Italia' },
  jp: { label: '日本' },
  lu: { label: 'Luxembourg / Luxemburg / Lëtezebuerg' },
  hu: { label: 'Magyarország' },
  nl: { label: 'Nederland' },
  no: { label: 'Norge' },
  nz: { label: 'New Zealand' },
  at: { label: 'Österreich' },
  pl: { label: 'Polska' },
  pt: { label: 'Portugal' },
  ru: { label: 'Россия' },
  ch: { label: 'Schweiz / Suisse / Svizzera' },
  sk: { label: 'Slovensko' },
  se: { label: 'Sverige' },
  vn: { label: 'Việt Nam' },
  ua: { label: 'Україна' },
  gb: { label: 'United Kingdom' },
  us: { label: 'United States' },
  cn: { label: '中国' }
}

export const podcastSearchRegionOptions = Object.keys(podcastSearchRegionMap).map((code) => ({ text: podcastSearchRegionMap[code].label, value: code }))

/** Every base key; the language value when it is non-empty, else the base value (legacy `loadi18n`). */
export function mergeStrings<K extends string>(base: Record<K, string>, lang: Partial<Record<string, string>>): Record<K, string> {
  const merged = {} as Record<K, string>
  for (const key of Object.keys(base) as K[]) merged[key] = lang[key] || base[key]
  return merged
}

interface LanguageState {
  /** Language code in use. */
  current: string
  /** Code from localStorage `lang` at start-up (legacy `$languageCodes.local`). */
  local: string | null
  /** Server default language (legacy `$languageCodes.server`). */
  server: string | null
  strings: Strings
}

export const useLanguage = create<LanguageState>()(() => ({ current: defaultCode, local: null, server: null, strings: { ...enUs } }))

const loaders = import.meta.glob<{ default: Record<string, string> }>(['../strings/*.json', '!../strings/en-us.json'])
const translations: Record<string, Record<string, string>> = { [defaultCode]: enUs }

async function loadTranslationStrings(code: string): Promise<Record<string, string> | null> {
  const load = loaders[`../strings/${code}.json`]
  if (!load) return null
  try {
    return (await load()).default
  } catch (error) {
    console.error('Failed to load i18n strings', code, error)
    return null
  }
}

/** Re-renders the caller when the language changes. */
export function useStrings(): Strings {
  return useLanguage((s) => s.strings)
}

/** Crockford's supplant (legacy regex): `{0}`-style placeholders get string/number values, anything else stays literal. */
export function supplant(str: string, subs: readonly unknown[]): string {
  return str.replace(/{([^{}]*)}/g, (a, b: string) => {
    const r = subs[Number(b)]
    return typeof r === 'string' || typeof r === 'number' ? String(r) : a
  })
}

/** `''` for an unknown key. */
export function getString(key: StringKey, subs?: (string | number)[]): string {
  const str = useLanguage.getState().strings[key]
  if (!str) return ''
  return subs?.length ? supplant(str, subs) : str
}

export function formatNumber(n: number): string {
  return Intl.NumberFormat(useLanguage.getState().current).format(n)
}

/** Weekday names in the current language, starting with Sunday. */
export function getDaysOfWeek(): string[] {
  const days: string[] = []
  for (let i = 0; i < 7; i++) days.push(new Date(2025, 0, 5 + i).toLocaleString(useLanguage.getState().current, { weekday: 'long' }))
  return days
}

/** Loads and applies a language: localStorage `lang`, date-fns default locale, `<html lang>`. Resolves `false` when unchanged or unknown. */
export async function setLanguageCode(code: string): Promise<boolean> {
  if (!code || useLanguage.getState().current === code) return false
  if (!languageCodeMap[code]) {
    console.warn(`Invalid lang code ${code}`)
    return false
  }
  const strings = translations[code] || (await loadTranslationStrings(code))
  if (!strings) {
    console.warn(`Invalid lang code ${code}`)
    return false
  }
  translations[code] = strings
  localStorage.setItem('lang', code)
  // Legacy names `no`, which date-fns lacks (it has `nb`): Norwegian keeps the previous date locale, as in legacy (ledger row).
  const locale = (dateFnsLocales as Record<string, Locale>)[languageCodeMap[code].dateFnsLocale]
  if (locale) setDefaultOptions({ locale })
  document.documentElement.lang = code
  useLanguage.setState({ current: code, strings: mergeStrings(enUs as Strings, strings) })
  return true
}

/** The server's default language; applies only when the browser has no local `lang` (legacy). */
export async function setServerLanguageCode(code: string | null | undefined): Promise<void> {
  if (!code) return
  if (!languageCodeMap[code]) {
    console.warn('invalid server language in', code)
    return
  }
  useLanguage.setState({ server: code })
  if (!useLanguage.getState().local && code !== defaultCode) await setLanguageCode(code)
}

/** Start-up: applies a valid localStorage `lang`, resets an invalid one to en-us (legacy `initialize`). */
export async function initLanguage(): Promise<void> {
  const localLanguage = localStorage.getItem('lang')
  if (!localLanguage) return
  if (!languageCodeMap[localLanguage]) {
    console.warn('Invalid local language code', localLanguage)
    localStorage.setItem('lang', defaultCode)
    return
  }
  useLanguage.setState({ local: localLanguage })
  await setLanguageCode(localLanguage)
}
