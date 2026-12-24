/// <reference lib="dom" />
// The page callbacks run in Chromium.
/**
 * Stored-HTML parity between trix 1.3.1 (legacy client) and trix 2.1.20 (this client): each input goes through
 * `editor.loadHTML(input)` in both, with legacy VueTrix's paragraph config, and the hidden inputs must match byte for byte.
 * Inputs: every non-empty `description` in the contract fixture DB plus a fixed set.
 *
 * Needs `scripts/fetch-legacy.sh && cd legacy/client && npm ci` (trix 1.3.1) and the Playwright Chromium build. Run: `bun client/scripts/trix-parity.ts`.
 */
import { Database } from 'bun:sqlite'
import { fileURLToPath } from 'node:url'
import { chromium, type Page } from '@playwright/test'
import { enableBreakParagraphOnReturn } from '../src/lib/trix-config.ts'

const path = (rel: string) => fileURLToPath(new URL(rel, import.meta.url))
const trixBuilds = {
  '1.3.1': path('../../legacy/client/node_modules/trix/dist/trix.js'),
  '2.1.20': path('../node_modules/trix/dist/trix.umd.js')
}
const fixtureDb = path('../../contract/fixtures/data/config/absdatabase.sqlite')

const fixed = [
  '<p>First paragraph</p><p>Second paragraph</p>',
  'Plain text without markup',
  '<div>A div block</div>',
  '<p>Some <b>bold</b>, <strong>strong</strong>, <i>italic</i> and <em>em</em> text</p>',
  '<p>A <a href="https://example.com/path?q=1&amp;r=2">link</a> inside</p>',
  '<ul><li>One</li><li>Two<ul><li>Nested</li></ul></li></ul><ol><li>First</li><li>Second<ol><li>Inner</li></ol></li></ol>',
  '<p>Line one<br>Line two<br><br>After a blank line</p>',
  '<h1>Heading</h1><p>Body</p>',
  '<blockquote>Quoted text</blockquote>',
  '<pre>  preformatted\n    code</pre>',
  '<p>Emoji 📚🎧 and accents: café, naïve</p>',
  '<p dir="rtl">مرحبا بالعالم</p><p>שלום עולם</p>',
  '<p><del>strike</del> &lt;escaped&gt; &amp; entities&nbsp;here</p>',
  '<script>alert(1)</script><p onclick="x()">Handlers stripped</p><img src="x.png">'
]

function fixtureDescriptions(): string[] {
  const db = new Database(fixtureDb, { readonly: true })
  const tables = db.query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE type = 'table'").all()
  const out: string[] = []
  for (const { name } of tables) {
    const columns = db.query<{ name: string }, []>(`PRAGMA table_info("${name}")`).all()
    if (!columns.some((c) => c.name === 'description')) continue
    for (const row of db.query<{ description: string }, []>(`SELECT description FROM "${name}" WHERE description IS NOT NULL AND description != ''`).all()) out.push(row.description)
  }
  db.close()
  return out
}

async function openEditor(page: Page, trixFile: string): Promise<void> {
  await page.setContent('<!DOCTYPE html><html><body><input type="hidden" id="content"><trix-editor input="content"></trix-editor></body></html>')
  await page.addScriptTag({ path: trixFile })
  await page.evaluate(`(${enableBreakParagraphOnReturn.toString()})(window.Trix)`)
  await page.waitForFunction(() => !!(document.querySelector('trix-editor') as (HTMLElement & { editor?: unknown }) | null)?.editor)
}

function serialize(page: Page, input: string): Promise<string> {
  return page.evaluate(async (html) => {
    const el = document.querySelector('trix-editor') as HTMLElement & { editor: { loadHTML(h: string): void } }
    el.editor.loadHTML(html)
    // Trix writes the hidden input when it syncs the document; let that run.
    await new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 0)))
    return (document.getElementById('content') as HTMLInputElement).value
  }, input)
}

const inputs = [...fixtureDescriptions(), ...fixed]
const browser = await chromium.launch()
try {
  const [legacy, current] = await Promise.all(
    Object.values(trixBuilds).map(async (file) => {
      const page = await browser.newPage()
      await openEditor(page, file)
      return page
    })
  )
  const versions = await Promise.all([legacy.evaluate(() => (window as unknown as { Trix: { VERSION: string } }).Trix.VERSION), current.evaluate(() => (window as unknown as { Trix: { VERSION: string } }).Trix.VERSION)])
  if (versions.join() !== Object.keys(trixBuilds).join()) throw new Error(`unexpected trix versions loaded: ${versions.join(', ')}`)

  let identical = 0
  for (const input of inputs) {
    const a = await serialize(legacy, input)
    const b = await serialize(current, input)
    // Every input has visible text, so an empty value means trix did not load it: fail rather than count it as identical.
    if (!a || !b) throw new Error(`empty serialization for ${JSON.stringify(input)}`)
    if (a === b) identical++
    else console.log(`DIFF\n  input:  ${JSON.stringify(input)}\n  1.3.1:  ${JSON.stringify(a)}\n  2.1.20: ${JSON.stringify(b)}`)
  }
  console.log(`fixture descriptions: ${inputs.length - fixed.length}, fixed inputs: ${fixed.length}`)
  console.log(`identical: ${identical}/${inputs.length}`)
  if (identical !== inputs.length) process.exitCode = 1
} finally {
  await browser.close()
}
