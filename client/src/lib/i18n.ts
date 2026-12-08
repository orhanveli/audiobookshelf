import { setDefaultOptions, type Locale } from 'date-fns'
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
  no: { label: 'Norsk', dateFnsLocale: 'nb' },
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

/** Per-language date-fns locale chunks (legacy bundled all of them). Keyed by `languageCodeMap[code].dateFnsLocale`. */
/** Exported so tests can simulate a failing or slow chunk load. */
export const dateFnsLocaleLoaders: Record<string, () => Promise<Locale>> = {
  ar: () => import('date-fns/locale/ar').then((m) => m.ar),
  be: () => import('date-fns/locale/be').then((m) => m.be),
  bg: () => import('date-fns/locale/bg').then((m) => m.bg),
  bn: () => import('date-fns/locale/bn').then((m) => m.bn),
  ca: () => import('date-fns/locale/ca').then((m) => m.ca),
  cs: () => import('date-fns/locale/cs').then((m) => m.cs),
  da: () => import('date-fns/locale/da').then((m) => m.da),
  de: () => import('date-fns/locale/de').then((m) => m.de),
  enUS: () => import('date-fns/locale/en-US').then((m) => m.enUS),
  es: () => import('date-fns/locale/es').then((m) => m.es),
  et: () => import('date-fns/locale/et').then((m) => m.et),
  fi: () => import('date-fns/locale/fi').then((m) => m.fi),
  fr: () => import('date-fns/locale/fr').then((m) => m.fr),
  he: () => import('date-fns/locale/he').then((m) => m.he),
  hr: () => import('date-fns/locale/hr').then((m) => m.hr),
  it: () => import('date-fns/locale/it').then((m) => m.it),
  ja: () => import('date-fns/locale/ja').then((m) => m.ja),
  lt: () => import('date-fns/locale/lt').then((m) => m.lt),
  hu: () => import('date-fns/locale/hu').then((m) => m.hu),
  ko: () => import('date-fns/locale/ko').then((m) => m.ko),
  nb: () => import('date-fns/locale/nb').then((m) => m.nb),
  nl: () => import('date-fns/locale/nl').then((m) => m.nl),
  pl: () => import('date-fns/locale/pl').then((m) => m.pl),
  ptBR: () => import('date-fns/locale/pt-BR').then((m) => m.ptBR),
  ru: () => import('date-fns/locale/ru').then((m) => m.ru),
  sk: () => import('date-fns/locale/sk').then((m) => m.sk),
  sl: () => import('date-fns/locale/sl').then((m) => m.sl),
  sv: () => import('date-fns/locale/sv').then((m) => m.sv),
  tr: () => import('date-fns/locale/tr').then((m) => m.tr),
  uk: () => import('date-fns/locale/uk').then((m) => m.uk),
  vi: () => import('date-fns/locale/vi').then((m) => m.vi),
  zhCN: () => import('date-fns/locale/zh-CN').then((m) => m.zhCN),
  zhTW: () => import('date-fns/locale/zh-TW').then((m) => m.zhTW)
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

let latestRequest = 0

/**
 * Loads and applies a language: localStorage `lang`, date-fns default locale, `<html lang>`. Resolves `false` when unchanged or unknown,
 * or when a newer call superseded this one (the last call wins, not the last import to resolve).
 */
export async function setLanguageCode(code: string): Promise<boolean> {
  if (!code) return false
  if (!languageCodeMap[code]) {
    console.warn(`Invalid lang code ${code}`)
    return false
  }
  // Bumped before the "unchanged" check so a call for the current language still supersedes a slower in-flight one.
  const request = ++latestRequest
  if (useLanguage.getState().current === code) return false
  const strings = translations[code] || (await loadTranslationStrings(code))
  if (!strings) {
    console.warn(`Invalid lang code ${code}`)
    return false
  }
  translations[code] = strings
  // The date locale is a lazy chunk: a failed load keeps the previous date locale but must not block the strings switch.
  let locale: Locale | undefined
  try {
    locale = await dateFnsLocaleLoaders[languageCodeMap[code].dateFnsLocale]?.()
  } catch (error) {
    console.error('Failed to load date locale', code, error)
  }
  if (request !== latestRequest) return false
  localStorage.setItem('lang', code)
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
