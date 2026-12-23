import { afterEach, expect, test } from 'vitest'
import { openExternalLinksInNewTab } from './external-links'

openExternalLinksInNewTab()
afterEach(() => document.body.replaceChildren())

/** Clicks the first link (or what is inside it) of `html` and returns the link. */
function click(html: string, selector = 'a'): HTMLAnchorElement {
  document.body.innerHTML = html
  // jsdom cannot navigate
  document.body.addEventListener('click', (e) => e.preventDefault(), { once: true })
  document.querySelector<HTMLElement>(selector)!.click()
  return document.querySelector('a')!
}

test.each([
  ['a link in rendered HTML', '<p><a href="https://example.com/x">x</a></p>', 'a'],
  ['a click on an element inside the link', '<a href="http://example.com"><b>x</b></a>', 'b'],
  ['a link that names its own target', '<a href="https://example.com" target="_top">x</a>', 'a']
])('%s opens in a new tab without an opener', (_, html, selector) => {
  const a = click(html, selector)
  expect(a.target).toBe('_blank')
  expect(a.rel).toBe('noopener')
})

test('keeps the rel a link already has', () => {
  expect(click('<a href="https://example.com" target="_blank" rel="noreferrer">x</a>').rel).toBe('noreferrer noopener')
})

test.each([['#12:30'], ['/item/1'], [`${location.origin}/item/1`], ['mailto:a@example.com']])('%s stays in this tab', (href) => {
  const a = click(`<a href="${href}">x</a>`)
  expect(a.target).toBe('')
  expect(a.rel).toBe('')
})
