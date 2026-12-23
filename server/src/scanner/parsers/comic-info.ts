// Legacy utils/parsers/parseComicInfoMetadata.js (https://anansi-project.github.io/docs/comicinfo/intro).
import type { XmlNode } from '../../lib/podcast-feed'

export interface ComicInfoMetadata {
  title: string | null
  series: Array<{ name: string; sequence: string | null }>
  description: string | null
}

/** `ComicInfo.xml` parsed by xml2js. */
export function parseComicInfoMetadata(comicInfoJson: XmlNode | null): ComicInfoMetadata | null {
  if (!comicInfoJson?.ComicInfo) return null

  const comicSeries: string | null = comicInfoJson.ComicInfo.Series?.[0]?.trim() || null
  const comicNumber: string | null = comicInfoJson.ComicInfo.Number?.[0]?.trim() || null
  const comicSummary: string | null = comicInfoJson.ComicInfo.Summary?.[0]?.trim() || null

  let title: string | null = null
  const series: ComicInfoMetadata['series'] = []
  if (comicSeries) {
    series.push({ name: comicSeries, sequence: comicNumber })
    title = comicNumber ? `${comicSeries} ${comicNumber}` : comicSeries
  }

  return { title, series, description: comicSummary }
}
