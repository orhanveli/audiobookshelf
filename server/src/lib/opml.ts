import { Parser } from 'htmlparser2'
import { logger } from './logger'

/** Legacy `utils/parsers/parseOPML.js`: every `<outline type="rss">` at any depth (htmlparser2 lower-cases attribute names). */
export function parseOpml(opmlText: string): Array<{ title: string; feedUrl: string }> {
  const feeds: Array<{ title: string; feedUrl: string }> = []
  const parser = new Parser({
    onopentag: (name, attribs) => {
      if (name !== 'outline' || attribs.type !== 'rss') return
      if (!attribs.xmlurl) logger.error('[parseOPML] Invalid opml outline tag has no xmlurl attribute')
      else feeds.push({ title: attribs.title || attribs.text || '', feedUrl: attribs.xmlurl })
    }
  })
  parser.write(opmlText)
  return feeds
}

const XML_CHARACTER_MAP: Record<string, string> = { '&': '&amp;', '"': '&quot;', "'": '&apos;', '<': '&lt;', '>': '&gt;' }

/** Legacy `libs/xml/escapeForXML.js`: anything without `replace` (null) passes through, and then prints as `null`. */
const escapeForXML = (value: string | null | undefined): string | null | undefined => (value && value.replace ? value.replace(/([&"<>'])/g, (c) => XML_CHARACTER_MAP[c]!) : value)

/** The podcast columns `GET /libraries/:id/opml` selects. */
export interface OpmlPodcast {
  title: string | null
  feedURL: string | null
  description: string | null
  itunesPageURL: string | null
  language: string | null
}

/**
 * Legacy `utils/generators/opmlGenerator.js` with `libs/xml` (indent on), byte for byte: the generator escapes each value and the
 * xml library escapes it again (`&` becomes `&amp;amp;`), a null title prints as `null`, and `htmlUrl` never appears because the
 * generator reads `podcast.itunesPageUrl` while the model attribute is `itunesPageURL` (porting/podcasts.md).
 */
export function generateOpml(podcasts: OpmlPodcast[]): string {
  const outlines = podcasts.flatMap((podcast) => {
    if (!podcast.feedURL) return []
    const attributes: Array<[string, string | null | undefined]> = [
      ['type', 'rss'],
      ['text', escapeForXML(podcast.title)],
      ['title', escapeForXML(podcast.title)],
      ['xmlUrl', escapeForXML(podcast.feedURL)]
    ]
    if (podcast.description) attributes.push(['description', escapeForXML(podcast.description)])
    if (podcast.language) attributes.push(['language', escapeForXML(podcast.language)])
    return [`        <outline ${attributes.map(([key, value]) => `${key}="${escapeForXML(value)}"`).join(' ')}/>\n`]
  })
  return (
    '<?xml version="1.0" encoding="UTF-8"?>\n' +
    '<opml version="1.0">\n' +
    '    <head>\n' +
    '        <title>Audiobookshelf Podcast Subscriptions</title>\n' +
    '    </head>\n' +
    '    <body>\n' +
    outlines.join('') +
    '    </body>\n' +
    '</opml>'
  )
}
