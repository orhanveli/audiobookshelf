import { eq } from 'drizzle-orm'
import type { Db } from '../../db'
import { customMetadataProviders, libraries } from '../../db/schema'
import { providerSlug, type CreatedCustomMetadataProvider, type CustomMetadataProviderRow, type NewCustomMetadataProvider } from '../../serializers/custom-metadata-provider'
import type { BookFinder } from './book-finder'

// Legacy `SearchController.js:10-45`.
const PROVIDER_NAMES: Record<string, string> = {
  all: 'All',
  best: 'Best',
  google: 'Google Books',
  itunes: 'iTunes',
  openlibrary: 'Open Library',
  fantlab: 'FantLab.ru',
  audiobookcovers: 'AudiobookCovers.com',
  audible: 'Audible.com',
  'audible.ca': 'Audible.ca',
  'audible.uk': 'Audible.co.uk',
  'audible.au': 'Audible.com.au',
  'audible.fr': 'Audible.fr',
  'audible.de': 'Audible.de',
  'audible.jp': 'Audible.co.jp',
  'audible.it': 'Audible.it',
  'audible.in': 'Audible.in',
  'audible.es': 'Audible.es',
  'storytel.se': 'Storytel (SE)',
  'storytel.no': 'Storytel (NO)',
  'storytel.dk': 'Storytel (DK)',
  'storytel.fi': 'Storytel (FI)',
  'storytel.is': 'Storytel (IS)',
  'storytel.nl': 'Storytel (NL)',
  'storytel.de': 'Storytel (DE)',
  'storytel.es': 'Storytel (ES)',
  'storytel.pl': 'Storytel (PL)',
  'storytel.tr': 'Storytel (TR)',
  'storytel.bg': 'Storytel (BG)',
  'storytel.it': 'Storytel (IT)',
  'storytel.th': 'Storytel (TH)',
  'storytel.id': 'Storytel (ID)',
  dr: 'D&R (dr.com.tr)',
  kitapyurdu: 'Kitapyurdu',
  audnexus: 'Audnexus'
}

type ProviderOption = { value: string; text: string }
/** `SearchController.formatProvider`. */
const formatProvider = (value: string): ProviderOption => ({ value, text: PROVIDER_NAMES[value] || value })
/** `SearchController.mapCustomProviders`. */
const mapCustomProviders = (rows: CustomMetadataProviderRow[]) => rows.map((p) => ({ value: providerSlug(p.id), text: p.name }))

/** Legacy `CustomMetadataProviderController` and `SearchController.getAllProviders`. */
export class CustomProviders {
  constructor(private readonly deps: { db: Db; bookFinder: BookFinder }) {}

  /** `customMetadataProviderModel.findAll()` (no order: rowid). */
  findAll(): Promise<CustomMetadataProviderRow[]> {
    return this.deps.db.select().from(customMetadataProviders)
  }

  async findById(id: string): Promise<CustomMetadataProviderRow | null> {
    return (await this.deps.db.select().from(customMetadataProviders).where(eq(customMetadataProviders.id, id)))[0] ?? null
  }

  /** `SearchController.js:236-251`: the `providers` payload, custom providers merged in after the built-in ones. */
  async getAllProviders() {
    const customProviders = await this.findAll()
    const customBookProviders = customProviders.filter((p) => p.mediaType === 'book')
    const customPodcastProviders = customProviders.filter((p) => p.mediaType === 'podcast')
    const all = this.deps.bookFinder.providers
    const bookProviders = all.filter((p) => p !== 'audiobookcovers')
    return {
      books: [...bookProviders.map(formatProvider), ...mapCustomProviders(customBookProviders)],
      booksCovers: [formatProvider('best'), ...all.map(formatProvider), ...mapCustomProviders(customBookProviders), formatProvider('all')],
      podcasts: [formatProvider('itunes'), ...mapCustomProviders(customPodcastProviders)]
    }
  }

  /** `customMetadataProviderModel.create(...)`: answers the values as sent, with the generated id and timestamps (the instance legacy holds). */
  async create(values: NewCustomMetadataProvider): Promise<CreatedCustomMetadataProvider> {
    const id = crypto.randomUUID()
    const now = new Date()
    // Values go to SQLite as sent: like Sequelize, a number or boolean is stored as the column's text affinity makes it ('5', '1').
    await this.deps.db.insert(customMetadataProviders).values({ ...(values as typeof customMetadataProviders.$inferInsert), id, createdAt: now, updatedAt: now })
    return { ...values, id, createdAt: now, updatedAt: now }
  }

  /** `CustomMetadataProviderController.js:73-93`: delete, then move libraries using it to the default provider of its media type. */
  async remove(provider: CustomMetadataProviderRow): Promise<void> {
    const fallbackProvider = provider.mediaType === 'book' ? 'google' : 'itunes'
    await this.deps.db.delete(customMetadataProviders).where(eq(customMetadataProviders.id, provider.id))
    // Sequelize's static `update` also stamps `updatedAt`.
    await this.deps.db
      .update(libraries)
      .set({ provider: fallbackProvider, updatedAt: new Date() })
      .where(eq(libraries.provider, providerSlug(provider.id)))
  }
}
