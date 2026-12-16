import { act, screen } from '@testing-library/react'
import { describe, expect, test, vi } from 'vitest'
import de from '@/strings/de.json'
import { renderWithProviders } from '@/test/render'
import { formatDate } from './format'
import { dateFnsLocaleLoaders, getString, initLanguage, mergeStrings, setLanguageCode, setServerLanguageCode, supplant, useLanguage, useStrings } from './i18n'

describe('supplant', () => {
  test('replaces string/number placeholders and leaves missing ones literal', () => {
    expect(supplant('a {0} b {1}', [1])).toBe('a 1 b {1}')
    expect(supplant('{0}', [{}])).toBe('{0}')
    expect(supplant('{0} {1}', ['x', 2])).toBe('x 2')
  })
})

describe('getString', () => {
  test('unknown key -> empty string', () => {
    expect(getString('NoSuchKey' as never)).toBe('')
  })

  test('substitutes', () => {
    expect(getString('MessageScheduleRunEveryWeekdayAtTime', ['day', '1:00'])).toBe('Run every day at 1:00')
  })
})

test('mergeStrings keeps every base key, takes the language value when set, drops extra keys', () => {
  expect(mergeStrings({ A: 'a', B: 'b' }, { A: 'x', C: 'c' })).toEqual({ A: 'x', B: 'b' })
  expect(mergeStrings({ A: 'a' }, { A: '' })).toEqual({ A: 'a' })
})

function CancelLabel() {
  const strings = useStrings()
  return <button>{strings.ButtonCancel}</button>
}

describe('setLanguageCode', () => {
  test('switches strings without a remount, stores lang, sets <html lang> and the date-fns locale', async () => {
    renderWithProviders(<CancelLabel />)
    expect(await screen.findByRole('button', { name: 'Cancel' })).toBeInTheDocument()
    const button = screen.getByRole('button')

    await act(() => setLanguageCode('de'))

    expect(button).toHaveTextContent(de.ButtonCancel)
    expect(screen.getByRole('button')).toBe(button)
    expect(localStorage.getItem('lang')).toBe('de')
    expect(document.documentElement.lang).toBe('de')
    expect(formatDate(new Date(2024, 2, 15).valueOf(), 'MMMM')).toBe('März')
    expect(useLanguage.getState().current).toBe('de')
  })

  test('Norwegian formats dates in Norwegian instead of keeping the previous language', async () => {
    await act(() => setLanguageCode('de'))
    await act(() => setLanguageCode('no'))
    expect(formatDate(new Date(2024, 2, 15).valueOf(), 'MMMM')).toBe('mars')
  })

  test('a failed date locale load still switches the strings', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(dateFnsLocaleLoaders, 'de').mockRejectedValue(new Error('chunk failed'))
    await expect(setLanguageCode('de')).resolves.toBe(true)
    expect(getString('ButtonCancel')).toBe(de.ButtonCancel)
    expect(localStorage.getItem('lang')).toBe('de')
  })

  test('the last call wins when an earlier one resolves later', async () => {
    const fr = await dateFnsLocaleLoaders.fr()
    vi.spyOn(dateFnsLocaleLoaders, 'de').mockImplementation(() => new Promise((resolve) => setTimeout(() => resolve(fr), 50)))
    const slow = setLanguageCode('de')
    await expect(setLanguageCode('fr')).resolves.toBe(true)
    await expect(slow).resolves.toBe(false)
    expect(useLanguage.getState().current).toBe('fr')
    expect(localStorage.getItem('lang')).toBe('fr')
  })

  test('a call for the current language supersedes a slower in-flight switch', async () => {
    const fr = await dateFnsLocaleLoaders.fr()
    vi.spyOn(dateFnsLocaleLoaders, 'de').mockImplementation(() => new Promise((resolve) => setTimeout(() => resolve(fr), 50)))
    const slow = setLanguageCode('de')
    await expect(setLanguageCode('en-us')).resolves.toBe(false)
    await expect(slow).resolves.toBe(false)
    expect(useLanguage.getState().current).toBe('en-us')
    expect(localStorage.getItem('lang')).toBeNull()
  })

  test('an unknown code changes nothing', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    await expect(setLanguageCode('xx')).resolves.toBe(false)
    expect(useLanguage.getState().current).toBe('en-us')
    expect(getString('ButtonCancel')).toBe('Cancel')
    expect(warn).toHaveBeenCalled()
  })
})

describe('initLanguage', () => {
  test('an invalid stored lang is reset to en-us', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    localStorage.setItem('lang', 'xx')
    await initLanguage()
    expect(localStorage.getItem('lang')).toBe('en-us')
    expect(useLanguage.getState().current).toBe('en-us')
  })

  test('a valid stored lang is loaded and wins over the server language', async () => {
    localStorage.setItem('lang', 'de')
    await initLanguage()
    expect(getString('ButtonCancel')).toBe(de.ButtonCancel)
    await setServerLanguageCode('fr')
    expect(useLanguage.getState().current).toBe('de')
    expect(useLanguage.getState().server).toBe('fr')
  })
})

test('setServerLanguageCode applies the server language when there is no local lang', async () => {
  await setServerLanguageCode('de')
  expect(useLanguage.getState().current).toBe('de')
  expect(getString('ButtonCancel')).toBe(de.ButtonCancel)
})
