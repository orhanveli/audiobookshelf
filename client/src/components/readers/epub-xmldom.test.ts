import ePub from 'epubjs'
import { afterEach, expect, it, vi } from 'vitest'

// epubjs falls back to @xmldom/xmldom (overridden to 0.8 in the root package.json) where the platform has no DOMParser.
afterEach(() => vi.unstubAllGlobals())

const files: Record<string, string> = {
  'META-INF/container.xml': `\uFEFF<?xml version="1.0"?>\r\n<!-- odd --><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path='OPS/content.opf' media-type="application/oebps-package+xml"/></rootfiles></container>`,
  'OPS/content.opf': `<?xml version="1.0" encoding="utf-8"?>\r\n<!DOCTYPE package>\r\n<?odd target?>
<package xmlns="http://www.idpf.org/2007/opf" version="2.0" unique-identifier="id"><!-- a > b -->
<metadata xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:opf="http://www.idpf.org/2007/opf">
<dc:identifier id="id">x</dc:identifier><dc:title >Caf&#xE9; &amp; &lt;Tea&gt;</dc:title
><dc:creator opf:role='aut'><![CDATA[A & B]]></dc:creator><dc:language>en</dc:language></metadata>
<manifest><item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/><item id="c1" href="one%20&amp;%20two.xhtml" media-type="application/xhtml+xml"></item></manifest>
<spine toc="ncx"><itemref idref="c1" linear='yes'/></spine></package>\r\n`,
  'OPS/toc.ncx': `<?xml version="1.0"?><ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1"><navMap><navPoint id="n1" playOrder="1"><navLabel><text>One &#38; two</text></navLabel><content src="one.xhtml"/></navPoint></navMap></ncx>`
}

it('opens a book with odd XML through the xmldom fallback', async () => {
  vi.stubGlobal('DOMParser', undefined)
  const { parse } = (ePub as unknown as { utils: { parse: (markup: string, mime: string) => unknown } }).utils
  expect(parse('<a/>', 'text/xml')).not.toBeInstanceOf(Document)
  const book = ePub('http://localhost/book/', {
    requestMethod: (url: string) => {
      const text = files[decodeURIComponent(new URL(url).pathname).replace('/book/', '')]
      return text === undefined ? Promise.reject(new Error(`no ${url}`)) : Promise.resolve(parse(text, 'text/xml'))
    }
  } as never)
  await book.opened
  const { metadata } = book.packaging as unknown as { metadata: { title: string; creator: string } }
  expect(metadata.title).toBe('Café & <Tea>')
  expect(metadata.creator).toBe('A & B')
  expect((book.spine as unknown as { spineItems: { href: string }[] }).spineItems.map((s) => s.href)).toEqual(['one%20&%20two.xhtml'])
  const navigation = await book.loaded.navigation
  expect(navigation.toc.map((t) => t.label)).toEqual(['One & two'])
  book.destroy()
})
