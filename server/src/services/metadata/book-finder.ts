import type { Db } from '../../db'
import { logger } from '../../lib/logger'
import { isStopping } from '../../lib/outgoing'
import { sanitize, stripAllTags } from '../../lib/sanitize'
import type { LibraryItemExpanded } from '../library-items'
import type { Fetch, Raw } from './http'
import { Audible } from './providers/audible'
import { AudiobookCovers } from './providers/audiobook-covers'
import type { Audnexus } from './providers/audnexus'
import { CustomProviderAdapter } from './providers/custom-provider-adapter'
import { DR } from './providers/dr'
import { FantLab } from './providers/fantlab'
import { GoogleBooks } from './providers/google-books'
import { ITunes } from './providers/itunes'
import { Kitapyurdu } from './providers/kitapyurdu'
import { OpenLibrary } from './providers/open-library'
import { Storytel } from './providers/storytel'
import { escapeRegExp, isValidASIN, levenshteinDistance, levenshteinSimilarity, looseIsNaN } from './text'

export interface BookSearchOptions {
  titleDistance?: unknown
  authorDistance?: unknown
  maxFuzzySearches?: unknown
}

const hasSubtitle = (title: string) => title.includes(': ') || title.includes(' - ')

function stripSubtitle(title: string): string {
  if (title.includes(': ')) return title.split(': ')[0]!.trim()
  if (title.includes(' - ')) return title.split(' - ')[0]!.trim()
  return title
}

const replaceAccentedChars = (str: string) => str.normalize('NFD').replace(/[\u0300-\u036f]/g, '')
const stripRedundantSpaces = (str: string) => str.replace(/\s+/g, ' ').trim()

export function cleanTitleForCompares(title: string | null | undefined, keepSubtitle = false): string {
  if (!title) return ''
  title = stripRedundantSpaces(title)
  // Remove subtitle if there (i.e. "Cool Book: Coolest Ever" becomes "Cool Book")
  const stripped = keepSubtitle ? title : stripSubtitle(title)
  // Remove text in parenthesis (i.e. "Ender's Game (Ender's Saga)" becomes "Ender's Game"); a negated class, no ReDoS
  let cleaned = stripped.replace(/\([^)]*\)/g, '')
  cleaned = cleaned.replace(/\s+/g, ' ').trim()
  // Remove single quotes (i.e. "Ender's Game" becomes "Enders Game")
  cleaned = cleaned.replace(/'/g, '')
  return replaceAccentedChars(cleaned).toLowerCase()
}

export function cleanAuthorForCompares(author: string | null | undefined): string {
  if (!author) return ''
  author = stripRedundantSpaces(author)
  let cleanAuthor = replaceAccentedChars(author).toLowerCase()
  // separate initials
  cleanAuthor = cleanAuthor.replace(/([a-z])\.([a-z])/g, '$1. $2')
  // remove middle initials
  cleanAuthor = cleanAuthor.replace(/(?<=\w\w)(\s+[a-z]\.?)+(?=\s+\w\w)/g, '')
  // remove et al.
  cleanAuthor = cleanAuthor.replace(/ et al\.?(?= |$)/g, '')
  return cleanAuthor
}

/** Legacy `BookFinder.TitleCandidates`. */
class TitleCandidates {
  candidates = new Set<string>()
  priorities: Record<string, number> = {}
  positions: Record<string, number> = {}
  currentPosition = 0

  constructor(readonly cleanAuthor: string) {}

  add(title: string): void {
    // if title contains the author, remove it
    title = this.#removeAuthorFromTitle(title)

    const titleTransformers: [RegExp, string][] = [
      [/(: |[,;_]| by ).*/g, ''], // Remove subtitle
      [/(^| )\d+k(bps)?( |$)/, ' '], // Remove bitrate
      [/ (2nd|3rd|\d+th)\s+ed(\.|ition)?/g, ''], // Remove edition
      [/(^| |\.)(m4b|m4a|mp3)( |$)/g, ''], // Remove file-type
      [/ a novel.*$/g, ''], // Remove "a novel"
      [/(^| )(un)?abridged( |$)/g, ' '], // Remove "unabridged/abridged"
      [/^\d+ | \d+$/g, ''] // Remove preceding/trailing numbers
    ]

    // Main variant
    const cleanTitle = cleanTitleForCompares(title).trim()
    if (!cleanTitle) return
    this.candidates.add(cleanTitle)
    this.priorities[cleanTitle] = 0
    this.positions[cleanTitle] = this.currentPosition

    let candidate = cleanTitle
    for (const [re, replacement] of titleTransformers) candidate = candidate.replace(re, replacement).trim()

    if (candidate != cleanTitle) {
      if (candidate) {
        this.candidates.add(candidate)
        this.priorities[candidate] = 0
        this.positions[candidate] = this.currentPosition
      }
      this.priorities[cleanTitle] = 1
    }
    this.currentPosition++
  }

  get size(): number {
    return this.candidates.size
  }

  getCandidates(): string[] {
    const candidates = [...this.candidates]
    candidates.sort((a, b) => {
      // Candidates that include only digits are also likely low quality
      const onlyDigits = /^\d+$/
      const includesOnlyDigitsDiff = Number(onlyDigits.test(a)) - Number(onlyDigits.test(b))
      if (includesOnlyDigitsDiff) return includesOnlyDigitsDiff
      // transformed candidates receive higher priority
      const priorityDiff = this.priorities[a]! - this.priorities[b]!
      if (priorityDiff) return priorityDiff
      // if same priority, prefer candidates that are closer to the beginning (e.g. titles before subtitles)
      return this.positions[a]! - this.positions[b]! // candidates with same priority always have different positions
    })
    logger.debug(`[TitleCandidates] Found ${candidates.length} fuzzy title candidates`)
    logger.debug(candidates)
    return candidates
  }

  delete(title: string): boolean {
    return this.candidates.delete(title)
  }

  #removeAuthorFromTitle(title: string): string {
    if (!this.cleanAuthor) return title
    const authorRe = new RegExp(`(^| | by |)${escapeRegExp(this.cleanAuthor)}(?= |$)`, 'g')
    const authorCleanedTitle = cleanAuthorForCompares(title)
    const authorCleanedTitleWithoutAuthor = authorCleanedTitle.replace(authorRe, '')
    if (authorCleanedTitleWithoutAuthor !== authorCleanedTitle) return authorCleanedTitleWithoutAuthor.trim()
    return title
  }
}

/** Legacy `BookFinder.AuthorCandidates`. */
class AuthorCandidates {
  candidates = new Set<string>()

  constructor(
    readonly cleanAuthor: string,
    readonly audnexus: Audnexus
  ) {
    if (cleanAuthor) this.candidates.add(cleanAuthor)
  }

  validateAuthor(name: string, region = '', maxLevenshtein = 2): Promise<string> {
    return this.audnexus.authorASINsRequest(name, region).then((asins: Raw) => {
      for (const [i, asin] of asins.entries()) {
        if (i > 10) break
        const cleanName = cleanAuthorForCompares(asin.name)
        if (!cleanName) continue
        if (cleanName.includes(name)) return name
        if (name.includes(cleanName)) return cleanName
        if (levenshteinDistance(cleanName, name) <= maxLevenshtein) return cleanName
      }
      return ''
    })
  }

  add(author: string): void {
    const cleanAuthor = cleanAuthorForCompares(author).trim()
    if (!cleanAuthor) return
    this.candidates.add(cleanAuthor)
  }

  get size(): number {
    return this.candidates.size
  }

  get agressivelyCleanAuthor(): string {
    if (this.cleanAuthor) {
      const agressivelyCleanAuthor = this.cleanAuthor.replace(/[,/-].*$/, '').trim()
      return agressivelyCleanAuthor ? agressivelyCleanAuthor : this.cleanAuthor
    }
    return ''
  }

  async getCandidates(): Promise<string[]> {
    const promises: Promise<string>[] = []
    for (const candidate of this.candidates) promises.push(this.validateAuthor(candidate))
    const results = [...new Set(await Promise.all(promises))]
    const filteredCandidates = results.filter((author) => author)
    // If no valid candidates were found, add back an aggresively cleaned author version
    if (!filteredCandidates.length && this.cleanAuthor) filteredCandidates.push(this.agressivelyCleanAuthor)
    // Always add an empty author candidate
    filteredCandidates.push('')
    logger.debug(`[AuthorCandidates] Found ${filteredCandidates.length} fuzzy author candidates`)
    logger.debug(filteredCandidates)
    return filteredCandidates
  }

  delete(author: string): boolean {
    return this.candidates.delete(author)
  }
}

/**
 * Legacy `finders/BookFinder.js`: provider list, fuzzy search and candidate order, match confidence. Every provider gets the
 * injected `fetch`; the custom provider adapter also reads `customMetadataProviders`.
 */
export class BookFinder {
  readonly #providerResponseTimeout = 10000
  readonly providers = [
    'google',
    'itunes',
    'openlibrary',
    'fantlab',
    'audiobookcovers',
    'audible',
    'audible.ca',
    'audible.uk',
    'audible.au',
    'audible.fr',
    'audible.de',
    'audible.jp',
    'audible.it',
    'audible.in',
    'audible.es',
    'storytel.se',
    'storytel.no',
    'storytel.dk',
    'storytel.fi',
    'storytel.is',
    'storytel.nl',
    'storytel.de',
    'storytel.es',
    'storytel.pl',
    'storytel.tr',
    'storytel.bg',
    'storytel.it',
    'storytel.th',
    'storytel.id',
    'dr',
    'kitapyurdu'
  ]
  verbose = false

  readonly openLibrary: OpenLibrary
  readonly googleBooks: GoogleBooks
  readonly audible: Audible
  readonly iTunesApi: ITunes
  readonly fantLab: FantLab
  readonly storytel: Storytel
  readonly dr: DR
  readonly kitapyurdu: Kitapyurdu
  readonly audiobookCovers: AudiobookCovers
  readonly customProviderAdapter: CustomProviderAdapter
  readonly audnexus: Audnexus

  constructor({ db, fetch, audnexus }: { db: Db; fetch: Fetch; audnexus: Audnexus }) {
    this.openLibrary = new OpenLibrary(fetch)
    this.googleBooks = new GoogleBooks(fetch)
    this.audible = new Audible(fetch)
    this.iTunesApi = new ITunes(fetch)
    this.audnexus = audnexus
    this.fantLab = new FantLab(fetch)
    this.storytel = new Storytel(fetch)
    this.dr = new DR(fetch)
    this.kitapyurdu = new Kitapyurdu(fetch)
    this.audiobookCovers = new AudiobookCovers(fetch)
    this.customProviderAdapter = new CustomProviderAdapter(db, fetch)
  }

  async findByISBN(isbn: string): Promise<Raw> {
    const book = await this.openLibrary.isbnLookup(isbn)
    if (book.errorCode) logger.error('Book not found')
    return book
  }

  /** Adds legacy's comparison fields (`cleanedTitle`, `titleDistance`, ...) to each result: they stay in the response. */
  filterSearchResults(books: Raw[], title: string, author: string, maxTitleDistance: number, maxAuthorDistance: number): Raw[] {
    const searchTitle = cleanTitleForCompares(title)
    const searchAuthor = cleanAuthorForCompares(author)
    return books
      .map((b) => {
        b.cleanedTitle = cleanTitleForCompares(b.title)
        b.titleDistance = levenshteinDistance(b.cleanedTitle, title)

        // Total length of search (title or both title & author)
        b.totalPossibleDistance = b.title.length

        if (author) {
          if (!b.author) {
            b.authorDistance = author.length
          } else {
            b.totalPossibleDistance += b.author.length
            b.cleanedAuthor = cleanAuthorForCompares(b.author)

            const cleanedAuthorDistance = levenshteinDistance(b.cleanedAuthor, searchAuthor)
            const authorDistance = levenshteinDistance(b.author || '', author)
            // Use best distance
            b.authorDistance = Math.min(cleanedAuthorDistance, authorDistance)

            // Check book author contains searchAuthor
            if (searchAuthor.length > 4 && b.cleanedAuthor.includes(searchAuthor)) b.includesAuthor = searchAuthor
            else if (author.length > 4 && b.author.includes(author)) b.includesAuthor = author
          }
        }
        b.totalDistance = b.titleDistance + (b.authorDistance || 0)

        // Check book title contains the searchTitle
        if (searchTitle.length > 4 && b.cleanedTitle.includes(searchTitle)) b.includesTitle = searchTitle
        else if (title.length > 4 && b.title.includes(title)) b.includesTitle = title

        return b
      })
      .filter((b) => {
        if (b.includesTitle) {
          // If search title was found in result title then skip over leven distance check
          if (this.verbose) logger.debug(`Exact title was included in "${b.title}", Search: "${b.includesTitle}"`)
        } else if (b.titleDistance > maxTitleDistance) {
          if (this.verbose) logger.debug(`Filtering out search result title distance = ${b.titleDistance}: "${b.cleanedTitle}"/"${searchTitle}"`)
          return false
        }

        if (author) {
          if (b.includesAuthor) {
            // If search author was found in result author then skip over leven distance check
            if (this.verbose) logger.debug(`Exact author was included in "${b.author}", Search: "${b.includesAuthor}"`)
          } else if (b.authorDistance > maxAuthorDistance) {
            if (this.verbose) logger.debug(`Filtering out search result "${b.author}", author distance = ${b.authorDistance}: "${b.author}"/"${author}"`)
            return false
          }
        }

        // If book total search length < 5 and was not exact match, then filter out
        if (b.totalPossibleDistance < 5 && b.totalDistance > 0) return false
        return true
      })
  }

  async getOpenLibResults(title: string, author: string, maxTitleDistance: number, maxAuthorDistance: number): Promise<Raw[]> {
    const books = await this.openLibrary.searchTitle(title, this.#providerResponseTimeout)
    if (this.verbose) logger.debug(`OpenLib Book Search Results: ${books.length || 0}`)
    if (books.errorCode) {
      if (!isStopping()) logger.error(`OpenLib Search Error ${books.errorCode}`)
      return []
    }
    const booksFiltered = this.filterSearchResults(books, title, author, maxTitleDistance, maxAuthorDistance)
    if (!booksFiltered.length && books.length) {
      if (this.verbose) logger.debug(`Search has ${books.length} matches, but no close title matches`)
    }
    booksFiltered.sort((a, b) => a.totalDistance - b.totalDistance)
    return booksFiltered
  }

  async getGoogleBooksResults(title: string, author: string): Promise<Raw[]> {
    const books: Raw = await this.googleBooks.search(title, author, this.#providerResponseTimeout)
    if (this.verbose) logger.debug(`GoogleBooks Book Search Results: ${books.length || 0}`)
    if (books.errorCode) {
      logger.error(`GoogleBooks Search Error ${books.errorCode}`)
      return []
    }
    // Google has good sort
    return books
  }

  async getFantLabResults(title: string, author: string): Promise<Raw[]> {
    const books: Raw = await this.fantLab.search(title, author, this.#providerResponseTimeout)
    if (this.verbose) logger.debug(`FantLab Book Search Results: ${books.length || 0}`)
    if (books.errorCode) {
      logger.error(`FantLab Search Error ${books.errorCode}`)
      return []
    }
    return books
  }

  /** `provider` e.g. `storytel.tr`. */
  async getStorytelResults(title: string, author: string, provider: string): Promise<Raw[]> {
    const books = await this.storytel.search(title, author, provider.split('.').pop(), this.#providerResponseTimeout)
    if (this.verbose) logger.debug(`Storytel Book Search Results: ${books.length || 0}`)
    return books
  }

  async getAudiobookCoversResults(search: string): Promise<Raw[]> {
    const covers = await this.audiobookCovers.search(search, this.#providerResponseTimeout)
    if (this.verbose) logger.debug(`AudiobookCovers Search Results: ${covers.length || 0}`)
    return covers || []
  }

  getiTunesAudiobooksResults(title: string): Promise<Raw[]> {
    return this.iTunesApi.searchAudiobooks(title, this.#providerResponseTimeout)
  }

  async getAudibleResults(title: string, author: string, asin: string | undefined, provider: string): Promise<Raw[]> {
    const region = provider.includes('.') ? provider.split('.').pop()! : ''
    const books = await this.audible.search(title, author, asin, region, this.#providerResponseTimeout)
    if (this.verbose) logger.debug(`Audible Book Search Results: ${books.length || 0}`)
    if (!books) return []
    return books
  }

  async getCustomProviderResults(title: string, author: string, isbn: unknown, providerSlug: string): Promise<Raw[]> {
    try {
      const books = await this.customProviderAdapter.search(title, author, isbn, providerSlug, 'book', this.#providerResponseTimeout)
      if (this.verbose) logger.debug(`Custom provider '${providerSlug}' Search Results: ${books.length || 0}`)
      return books
    } catch (error) {
      logger.error(`Error searching Custom provider '${providerSlug}':`, error)
      return []
    }
  }

  /**
   * Search for books including fuzzy searches. `isbn` is `unknown` because `findCovers` passes its options object there, as
   * legacy does.
   */
  async search(libraryItem: LibraryItemExpanded | null, provider: string, title: string, author: string, isbn?: unknown, asin?: string, options: BookSearchOptions = {}): Promise<Raw[]> {
    let books: Raw[] = []
    const maxTitleDistance = !looseIsNaN(options.titleDistance) ? Number(options.titleDistance) : 4
    const maxAuthorDistance = !looseIsNaN(options.authorDistance) ? Number(options.authorDistance) : 4
    const maxFuzzySearches = !looseIsNaN(options.maxFuzzySearches) ? Number(options.maxFuzzySearches) : 5
    let numFuzzySearches = 0

    // Custom providers are assumed to be correct
    if (provider.startsWith('custom-')) return this.getCustomProviderResults(title, author, isbn, provider)

    if (!title) return books

    // Truncate excessively long inputs to prevent ReDoS attacks
    const MAX_INPUT_LENGTH = 500
    title = title.substring(0, MAX_INPUT_LENGTH)
    author = author?.substring(0, MAX_INPUT_LENGTH) || author

    const isTitleAsin = isValidASIN(title.toUpperCase())

    let actualTitleQuery = title
    let actualAuthorQuery = author
    // Upstream #5729: `Title [B0XXXXXXXX]`, as Libation names files. Only for this first search: the fuzzy ones would look it up again.
    const titleAsin = title.match(/(?: |^)\[(B0[A-Z0-9]{8})\](?= |$)/i)?.[1]?.toUpperCase()
    books = await this.runSearch(actualTitleQuery, actualAuthorQuery, provider, asin || titleAsin, maxTitleDistance, maxAuthorDistance)

    if (!books.length && maxFuzzySearches > 0) {
      // Normalize title and author
      title = title.trim().toLowerCase()
      author = author?.trim().toLowerCase() || ''

      const cleanAuthor = cleanAuthorForCompares(author)

      // Now run up to maxFuzzySearches fuzzy searches
      const authorCandidateSet = new AuthorCandidates(cleanAuthor, this.audnexus)

      // Remove underscores and parentheses with their contents, and replace with a separator (negated classes, no ReDoS)
      const cleanTitle = title.replace(/\[[^\]]*\]|\([^)]*\)|{[^}]*}|_/g, ' - ')
      // Split title into hypen-separated parts
      const titleParts = cleanTitle.split(/ - | -|- /)
      for (const titlePart of titleParts) authorCandidateSet.add(titlePart)
      const authorCandidates = await authorCandidateSet.getCandidates()
      loop_author: for (const authorCandidate of authorCandidates) {
        const titleCandidateSet = new TitleCandidates(authorCandidate)
        for (const titlePart of titleParts) titleCandidateSet.add(titlePart)
        const titleCandidates = titleCandidateSet.getCandidates()
        for (const titleCandidate of titleCandidates) {
          if (titleCandidate == actualTitleQuery && authorCandidate == actualAuthorQuery) continue // We already tried this
          if (++numFuzzySearches > maxFuzzySearches) break loop_author
          actualTitleQuery = titleCandidate
          actualAuthorQuery = authorCandidate
          books = await this.runSearch(actualTitleQuery, actualAuthorQuery, provider, asin, maxTitleDistance, maxAuthorDistance)
          if (books.length) break loop_author
        }
      }
    }

    if (books.length && libraryItem) {
      const isAudibleProvider = provider.startsWith('audible')
      const duration = (libraryItem?.media as { duration?: number | null } | undefined)?.duration
      const libraryItemDurationMinutes = duration ? duration / 60 : null

      books.forEach((book) => {
        if (typeof book !== 'object' || !isAudibleProvider) return
        book.matchConfidence = this.calculateMatchConfidence(book, libraryItemDurationMinutes, actualTitleQuery, actualAuthorQuery, isTitleAsin)
      })

      if (isAudibleProvider && libraryItemDurationMinutes) {
        books.sort((a, b) => {
          const aDuration = a.duration || Number.POSITIVE_INFINITY
          const bDuration = b.duration || Number.POSITIVE_INFINITY
          return Math.abs(aDuration - libraryItemDurationMinutes) - Math.abs(bDuration - libraryItemDurationMinutes)
        })
      }
    }
    return books
  }

  /** Match confidence (0 to 1) of an Audible result: duration weighs 0.7, title 0.2, author 0.1; an ASIN title is always 1. */
  calculateMatchConfidence(book: Raw, libraryItemDurationMinutes: number | null, actualTitleQuery: string, actualAuthorQuery: string, isTitleAsin: boolean): number {
    // ASIN results are always a match
    if (isTitleAsin) return 1.0

    let durationScore: number
    if (libraryItemDurationMinutes && typeof book.duration === 'number') {
      const durationDiff = Math.abs(book.duration - libraryItemDurationMinutes)
      // diff 0-1: 1.0; (1, 5]: 1.1 - 0.1 * diff; (5, 10]: 1.2 - 0.12 * diff; over 10: 0
      if (durationDiff <= 1) durationScore = 1.0
      else if (durationDiff <= 5) durationScore = 1.1 - 0.1 * durationDiff
      else if (durationDiff <= 10) durationScore = 1.2 - 0.12 * durationDiff
      else durationScore = 0.0
      logger.debug(`[BookFinder] Duration diff: ${durationDiff}, durationScore: ${durationScore}`)
    } else {
      // Default score if library item duration or book duration is not available
      durationScore = 0.1
    }

    const calculateTitleScore = (titleQuery: string, book: Raw, keepSubtitle = false) => {
      const cleanTitle = cleanTitleForCompares(book.title || '', keepSubtitle)
      const cleanSubtitle = keepSubtitle && book.subtitle ? `: ${book.subtitle}` : ''
      const normBookTitle = `${cleanTitle}${cleanSubtitle}`
      const normTitleQuery = cleanTitleForCompares(titleQuery, keepSubtitle)
      const titleSimilarity = levenshteinSimilarity(normTitleQuery, normBookTitle)
      logger.debug(`[BookFinder] keepSubtitle: ${keepSubtitle}, normBookTitle: ${normBookTitle}, normTitleQuery: ${normTitleQuery}, titleSimilarity: ${titleSimilarity}`)
      return titleSimilarity
    }
    const titleQueryHasSubtitle = hasSubtitle(actualTitleQuery)
    const titleScore = calculateTitleScore(actualTitleQuery, book, titleQueryHasSubtitle)

    let authorScore: number
    const normAuthorQuery = cleanAuthorForCompares(actualAuthorQuery)
    const normBookAuthor = cleanAuthorForCompares(book.author || '')
    if (!normAuthorQuery) {
      // Original query had no author
      authorScore = 1.0 // Neutral score
    } else if (normBookAuthor) {
      const bookAuthorParts = normBookAuthor.split(',').map((name) => name.trim().toLowerCase())
      // Filter out empty parts that might result from ", ," or trailing/leading commas
      const validBookAuthorParts = bookAuthorParts.filter((p) => p.length > 0)
      if (validBookAuthorParts.length === 0) {
        // Book author string was present but effectively empty (e.g. ",,"): a mismatch
        authorScore = 0.0
      } else {
        let maxPartScore = levenshteinSimilarity(normAuthorQuery, normBookAuthor)
        logger.debug(`[BookFinder] normAuthorQuery: ${normAuthorQuery}, normBookAuthor: ${normBookAuthor}, similarity: ${maxPartScore}`)
        if (validBookAuthorParts.length > 1 || normBookAuthor.includes(',')) {
          validBookAuthorParts.forEach((part) => {
            const similarity = levenshteinSimilarity(normAuthorQuery, part)
            logger.debug(`[BookFinder] normAuthorQuery: ${normAuthorQuery}, bookAuthorPart: ${part}, similarity: ${similarity}`)
            maxPartScore = Math.max(maxPartScore, similarity)
          })
        }
        authorScore = maxPartScore
      }
    } else {
      // Query has an author, the book does not
      authorScore = 0.0
    }

    const W_DURATION = 0.7
    const W_TITLE = 0.2
    const W_AUTHOR = 0.1

    logger.debug(`[BookFinder] Duration score: ${durationScore}, Title score: ${titleScore}, Author score: ${authorScore}`)
    const confidence = W_DURATION * durationScore + W_TITLE * titleScore + W_AUTHOR * authorScore
    logger.debug(`[BookFinder] Confidence: ${confidence}`)
    return Math.max(0, Math.min(1, confidence))
  }

  /** `asin` is only used by the audible providers, the distances only by openlibrary. */
  async runSearch(title: string, author: string, provider: string, asin: string | undefined, maxTitleDistance: number, maxAuthorDistance: number): Promise<Raw[]> {
    logger.debug(`Book Search: title: "${title}", author: "${author || ''}", provider: ${provider}`)

    let books: Raw[]
    if (provider === 'google') books = await this.getGoogleBooksResults(title, author)
    else if (provider.startsWith('audible')) books = await this.getAudibleResults(title, author, asin, provider)
    else if (provider === 'itunes') books = await this.getiTunesAudiobooksResults(title)
    else if (provider === 'openlibrary') books = await this.getOpenLibResults(title, author, maxTitleDistance, maxAuthorDistance)
    else if (provider === 'fantlab') books = await this.getFantLabResults(title, author)
    else if (provider.startsWith('storytel.')) books = await this.getStorytelResults(title, author, provider)
    else if (provider === 'dr') books = await this.dr.search(title, author, this.#providerResponseTimeout)
    else if (provider === 'kitapyurdu') books = await this.kitapyurdu.search(title, author, this.#providerResponseTimeout)
    else if (provider === 'audiobookcovers') books = await this.getAudiobookCoversResults(title)
    else books = await this.getGoogleBooksResults(title, author)

    books.forEach((book) => {
      if (book.description) {
        book.description = sanitize(book.description)
        book.descriptionPlain = stripAllTags(book.description)
      }
    })
    return books
  }

  /** Legacy passes `options` as `search`'s fifth argument (`isbn`), so its distance options never reach `search`; ported as is. */
  async findCovers(provider: string, title: string, author: string, options: BookSearchOptions = {}): Promise<string[]> {
    let searchResults: Raw[] = []

    if (provider === 'all') {
      for (const providerString of this.providers) {
        const providerResults = await this.search(null, providerString, title, author, options)
        logger.debug(`[BookFinder] Found ${providerResults.length} covers from ${providerString}`)
        searchResults.push(...providerResults)
      }
    } else if (provider === 'best') {
      // Best providers: google, fantlab, and audible.com
      for (const providerString of ['google', 'fantlab', 'audible']) {
        const providerResults = await this.search(null, providerString, title, author, options)
        logger.debug(`[BookFinder] Found ${providerResults.length} covers from ${providerString}`)
        searchResults.push(...providerResults)
      }
    } else {
      searchResults = await this.search(null, provider, title, author, options)
    }
    logger.debug(`[BookFinder] FindCovers search results: ${searchResults.length}`)

    const covers: string[] = []
    searchResults.forEach((result) => {
      if (result.covers && result.covers.length) covers.push(...result.covers)
      if (result.cover) covers.push(result.cover)
    })
    return [...new Set(covers)]
  }

  findChapters(asin: string, region: string): Promise<Raw> {
    return this.audnexus.getChaptersByASIN(asin, region)
  }
}
