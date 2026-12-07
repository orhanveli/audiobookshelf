import sanitizeHtml from 'sanitize-html'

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
