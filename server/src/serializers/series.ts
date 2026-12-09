import type { SeriesRow } from '../db/schema'
import { getTitlePrefixAtEnd, sortingPrefixes } from '../lib/sorting'

/** Legacy `Series.toOldJSON`. Key order is part of the contract with clients and the parity suite. */
export function seriesToOldJSON(series: SeriesRow) {
  return {
    id: series.id,
    name: series.name,
    nameIgnorePrefix: getTitlePrefixAtEnd(series.name, sortingPrefixes()),
    description: series.description,
    addedAt: series.createdAt.valueOf(),
    updatedAt: series.updatedAt.valueOf(),
    libraryId: series.libraryId
  }
}

/** Legacy `Series.toJSONMinimal(sequence)`. */
export const seriesToJSONMinimal = (series: SeriesRow, sequence: string | null) => ({ id: series.id, name: series.name, sequence })
