import sanitizeHtml from 'sanitize-html'
import htmlEntities from './html-entities.json'

/** Port of legacy utils/htmlSanitizer `sanitize`: same allow-list; non-strings become ''. */
export function sanitize(html: unknown): string {
  if (typeof html !== 'string') return ''
  return sanitizeHtml(html, {
    allowedTags: ['p', 'ol', 'ul', 'li', 'a', 'strong', 'em', 'del', 'br', 'b', 'i'],
    disallowedTagsMode: 'discard',
    allowedAttributes: { a: ['href', 'name', 'target'] },
    allowedSchemes: ['http', 'https', 'mailto'],
    allowProtocolRelative: false
  })
}

/** Legacy `htmlSanitizer.stripAllTags`: drop every tag; decode entities by default. */
export function stripAllTags(html: unknown, shouldDecodeEntities = true): string {
  if (typeof html !== 'string') return ''
  const sanitized = sanitizeHtml(html, { allowedTags: [], disallowedTagsMode: 'discard' })
  return shouldDecodeEntities ? decodeHTMLEntities(sanitized) : sanitized
}

const entities: Record<string, string> = htmlEntities

function decodeHTMLEntities(text: string): string {
  return text.replace(/&([^;]+);?/g, (entity) => (entity in entities ? entities[entity]! : entity))
}
