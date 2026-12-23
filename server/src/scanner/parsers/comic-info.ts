// Legacy utils/parsers/parseComicInfoMetadata.js (https://anansi-project.github.io/docs/comicinfo/intro).
import type { XmlNode } from '../../lib/podcast-feed'

export interface ComicInfoMetadata {
  title: string | null
  series: Array<{ name: string; sequence: string | null }>
  description: string | null
}

/** The element's text; null when it is missing, blank, or has attributes or children (an object). */
function textOf(value: unknown): string | null {
  return typeof value === 'string' ? value.trim() || null : null
}

/** `ComicInfo.xml` parsed by xml2js. */
export function parseComicInfoMetadata(comicInfoJson: XmlNode | null): ComicInfoMetadata | null {
  if (!comicInfoJson?.ComicInfo) return null

  const comicSeries = textOf(comicInfoJson.ComicInfo.Series?.[0])
  const comicNumber = textOf(comicInfoJson.ComicInfo.Number?.[0])
  const comicSummary = textOf(comicInfoJson.ComicInfo.Summary?.[0])

  let title: string | null = null
  const series: ComicInfoMetadata['series'] = []
  if (comicSeries) {
    series.push({ name: comicSeries, sequence: comicNumber })
    title = comicNumber ? `${comicSeries} ${comicNumber}` : comicSeries
  }

  return { title, series, description: comicSummary }
}
