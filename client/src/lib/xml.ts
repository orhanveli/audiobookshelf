export type XmlJson = { [key: string]: XmlJson | string | null }

function fieldsOf(parent: Element): XmlJson {
  const json: XmlJson = {}
  for (const el of Array.from(parent.children)) {
    if (!el.children.length) json[el.nodeName] = el.textContent || null
    // elements that carry attributes only (ComicInfo's `Pages`) have nothing to show, as in legacy
    else if (el.textContent?.trim()) json[el.nodeName] = fieldsOf(el)
  }
  return json
}

/**
 * The fields under the root element, without attributes; none when it is not well-formed XML. The browser's parser instead of legacy's
 * `$xmlToJson` pattern: that backtracks exponentially, so a comic's ComicInfo.xml could hang the tab.
 */
export function xmlToJson(xml: string): XmlJson {
  const doc = new DOMParser().parseFromString(xml.trimStart(), 'text/xml')
  return doc.querySelector('parsererror') ? {} : fieldsOf(doc.documentElement)
}
