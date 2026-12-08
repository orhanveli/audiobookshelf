export type XmlJson = { [key: string]: XmlJson | string | null }

/** Legacy `$xmlToJson`: a regex walk of simple XML (no attributes kept). */
export function xmlToJson(xml: string): XmlJson {
  const json: XmlJson = {}
  for (const res of xml.matchAll(/(?:<(\w*)(?:\s[^>]*)*>)((?:(?!<\1).)*)(?:<\/\1>)|<(\w*)(?:\s*)*\/>/gm)) {
    const key = res[1] || res[3]
    const value = res[2] && xmlToJson(res[2])
    json[key] = (value && Object.keys(value).length ? value : res[2]) || null
  }
  return json
}
