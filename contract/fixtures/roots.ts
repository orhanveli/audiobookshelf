import { readFileSync } from 'node:fs'
import path from 'node:path'

/**
 * Every absolute root the legacy build stored in the committed fixture DB, as recorded by `build.ts` in
 * data/build-roots.json (media dir, config dir, metadata dir; also data/media-root.txt for the media one).
 * The harness rewrites each of these prefixes in every TEXT column of its temp DB copy. Read from the file, not hardcoded,
 * so a fixture rebuilt on another OS (different temp dir) keeps working without touching code.
 */
export const FIXTURE_BUILD_ROOTS: { media: string; config: string; metadata: string } = JSON.parse(readFileSync(path.join(import.meta.dir, 'data/build-roots.json'), 'utf8'))
