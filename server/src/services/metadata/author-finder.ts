import type { Audnexus, AuthorSearchObj } from './providers/audnexus'
import { looseIsNaN } from './text'

/** Legacy `finders/AuthorFinder.js` lookups. `saveAuthorImage` is A2's (`deps.areas.items.saveAuthorImage`). */
export class AuthorFinder {
  constructor(readonly audnexus: Audnexus) {}

  findAuthorByASIN(asin: string, region?: string): Promise<AuthorSearchObj | null> | null {
    if (!asin) return null
    return this.audnexus.findAuthorByASIN(asin, region)
  }

  async findAuthorByName(name: string, region?: string, options: { maxLevenshtein?: unknown } = {}): Promise<AuthorSearchObj | null> {
    if (!name) return null
    const maxLevenshtein = !looseIsNaN(options.maxLevenshtein) ? Number(options.maxLevenshtein) : 3
    const author = await this.audnexus.findAuthorByName(name, region, maxLevenshtein)
    if (!author?.name) return null
    return author
  }
}
