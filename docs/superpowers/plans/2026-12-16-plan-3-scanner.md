# Plan 3 · SC Scanner

> Part of Plan 3. Read the index first: `docs/superpowers/plans/2026-12-16-plan-3-realtime-background.md` (Global Constraints, Review Focus, rulings, area table, branches and merges, shared files), then the Interfaces blocks of `2026-12-16-plan-3-shared.md` (SH1–SH5, referred to below by number). Two workers, in order: **SC1** (file level, branch `modernize/p3-scan-files`, tasks SC1.1–SC1.7) and **SC2** (library level, branch `modernize/p3-scan-library`, tasks SC2.1–SC2.3, branched after SC1 merges). Deviations go in `server/porting/scanner.md` (created by SC1.1). Every task ends with `cd server && bun test` → pass, `bunx tsc --noEmit -p server` and `-p contract` → clean, `bun contract/src/run.ts` → all cases match, then its commit.

**Goal:** `LibraryScanPort` becomes a real service: library scans, single-item scans, watcher batches and match-all bookkeeping write the same DB rows, files and socket events as legacy `scanner/*`.

**Architecture:** SC1 ports the file-level pieces as plain modules and classes under `server/src/scanner/` (parsers, file discovery, scan data, audio file scanner, metadata sources, book and podcast scanners), each proven against the legacy module run in-process on the same input. SC2 adds `LibraryItemScanner`, `LibraryScanner` and the watcher batch path, and `ScanService` (the port) built in `ports/real.ts`. Everything the scanner needs from other areas is read at call time through `ctx.ports()` and `ctx.deps()` (SH1 `PortContext`).

**Tech Stack:** as the index. New here: legacy's vendored `libs/nodeStreamZip` (copied as `server/src/lib/node-stream-zip.cjs`, the Plan 2 vendoring pattern of `fuse.cjs`) for epub and cbz; `node-unrar-js@2.0.2` (legacy's lockfile version and the registry's latest, `bun info` on 2026-12-16) for cbr. `xml2js@0.5.0`, `sanitize-html` are already server dependencies.

**Spec:** `docs/superpowers/specs/2026-12-07-stack-modernization-design.md` §5.2 (Realtime and Background work). Roadmap "Carried from Plan 2" (scanner entry points) and "Carried from Plan 4" (server-side HTML sanitizing of scanned descriptions).

**Owns:** `server/src/scanner/**`, `server/src/lib/node-stream-zip.{cjs,d.cts}` + `server/src/lib/node-stream-zip.LICENSE` (shared commit, SC1.2), `server/test/scanner/**`, `server/test/fixtures/scanner/**`, `server/porting/scanner.md`, `contract/sockets/scanner.ts`, `contract/cases/p3-scanner-*.ts`, the `scan:` line of `server/src/ports/real.ts` (SC2.1), the entries of `contract/cases/pending/plan3/{libraries,items}.ts` that the index gives to SC2.

**Does not own:** quick match and `matchLibraryItems` (A7, `services/metadata/quick-match.ts`; it already calls `ports.scan.isScanning` / `addScanning` / `isScanCanceled` / `removeScanning`), `prober` / `MediaProbeData` / `extractCoverArt` (SH3), `ffprobe` and `metadata-object` routes (MT), the watcher itself (WC calls `ports.scan.scanFilesChanged`).

## Global Constraints (area additions; the index's hold)

- Directory listings are sorted byte by byte (`Buffer.compare`) before use, as Node's `readdir` returns them (libuv `scandir`); Bun's `readdir` keeps the directory's own order. Precedent: `services/admin/filesystem.ts:40`. Every list legacy builds from a directory (library files, audio track order, item groups) depends on it.
- Inodes are strings from `stat(path, { bigint: true })`, as legacy `getFileTimestampsWithIno` / `getIno`.
- Scanner logs go through `lib/logger.ts` with legacy's text, and per scan into the scan log file (`<metadata>/logs/scans/YYYY-MM-DD_<scanId>.txt`, `LibraryScan.saveLog`), which `services/admin/daily-log.ts` already serves.
- DB writes use the house transaction idiom where legacy saves several rows together (`libraryItemModel.create` with includes = one transaction); Sequelize date strings via the existing schema columns; no schema change.
- The scanner calls other areas only at call time: `ctx.ports().realtime` / `.tasks`, `ctx.deps().areas.metadata.bookFinder`, `ctx.deps().areas.items.covers` / `.cache`, `ctx.deps().feeds`, `ctx.deps().media` (SH4 `FfmpegRunner`).

## Review Focus (area)

- **Bun `readdir` order differs from Node's:** a book folder `10.mp3, 2.mp3, 01.mp3` created in that order must get the same `libraryFiles` order and the same smart track order as legacy. Pinned in SC1.3 (`recurseFiles` order test) and SC1.4 (`runSmartTrackOrder` cases).
- **Malformed metadata files** (OPF with no `dc:title`, an NFO with HTML, a `metadata.json` that is not JSON, an epub that is not a zip, a cbr with a bad header): the scan logs and continues with the other sources, as legacy; the item is still added. Pinned in SC1.1, SC1.2 and SC1.5 tests with the broken fixtures.
- **HTML in scanned descriptions** (`<script>`, `onerror=`, `javascript:` links in an OPF, NFO, `desc.txt`, `metadata.json` or audio `comment` tag): stored sanitized exactly as legacy (`sanitize` / `stripAllTags`), since the React client renders it as HTML. Pinned in SC1.5 (book) and SC1.7 (podcast).
- **Cancel while scanning thousands of items:** cancel is honoured between items (the next item is not scanned, the task finishes "Task canceled by user", `lastScan` not saved, the library leaves `isScanning`). Pinned in SC2.2.
- **Item moved or renamed on disk** (same inode, new path; single-file item becoming a folder): matched by inode as legacy (`ItemToItemInoMatch`, `ItemToFileInoMatch`), the row updated, not duplicated. Pinned in SC2.2 (full scan) and SC2.3 (watcher batch).

---

## Interfaces (what SC2, PD and MT code against)

```ts
// server/src/scanner/scan-log.ts — legacy ScanLogger.js and LibraryScan.js
export interface ScanLog {                       // what the scanners need from either
  verbose: boolean
  authorsRemovedFromBooks: string[]; authorsNumBooksChangedIds: Set<string>; seriesRemovedFromBooks: string[]
  addLog(level: number /* lib/logger LogLevel */, ...args: unknown[]): void
}
export class ScanLogger implements ScanLog { setData(type: string, name: string): void; setComplete(): void; toJSON(): unknown }
export class LibraryScan implements ScanLog {
  readonly id: string                            // uuid
  library: LibraryWithFolders; failureItem: string | null
  resultsMissing: number; resultsAdded: number; resultsUpdated: number
  setData(library: LibraryWithFolders, type?: 'scan'): void
  setComplete(): void
  get scanResults(): unknown; get resultStats(): string; get elapsedTimestamp(): string; get logFilename(): string
  saveLog(metadataPath: string): Promise<void>
}

// server/src/scanner/library-item-scan-data.ts — legacy LibraryItemScanData.js, every getter kept
export class LibraryItemScanData {
  constructor(data: { libraryFolderId: string; libraryId: string; mediaType: 'book' | 'podcast'; ino: string; mtimeMs: number; ctimeMs: number; birthtimeMs: number; path: string; relPath: string; isFile: boolean; mediaMetadata: FilenameMetadata; libraryFiles: LibraryFileObject[] })
  hasChanges: boolean; hasPathChange: boolean
  libraryFilesRemoved: LibraryFileObject[]; libraryFilesAdded: LibraryFileObject[]; libraryFilesModified: Array<{ old: LibraryFileObject; new: LibraryFileObject }>
  checkLibraryItemData(existing: LibraryItemRow, log: ScanLog): Promise<boolean>
  // getters: libraryItemObject, hasLibraryFileChanges, hasAudioFileChanges, audio|image|ebookLibraryFiles{,Added,Removed,Modified},
  // descTxtLibraryFile, readerTxtLibraryFile, metadataAbsLibraryFile, metadataJsonLibraryFile, metadataOpfLibraryFile, metadataNfoLibraryFile
}

// server/src/scanner/scandir.ts and file-utils.ts — legacy utils/scandir.js, utils/fileUtils.js (scanner parts)
export type FilenameMetadata = Record<string, unknown>   // legacy LibraryItemFilenameMetadata, keys in legacy order
export function groupFileItemsIntoLibraryItemDirs(mediaType: 'book' | 'podcast', fileItems: FilePathItem[], audiobooksOnly: boolean, includeNonMediaFiles?: boolean): Record<string, string[]>
export function buildLibraryFile(libraryItemPath: string, files: string[]): Promise<LibraryFileObject[]>
export function getDataFromMediaDir(mediaType: 'book' | 'podcast', folderPath: string, relPath: string): FilenameMetadata
export function checkFilepathIsAudioFile(path: string): boolean
export interface FilePathItem { name: string; path: string; reldirpath: string; fullpath: string; extension: string; deep: number }
export function recurseFiles(path: string, relPathToReplace?: string | null): Promise<FilePathItem[]>
export function getFileTimestampsWithIno(path: string): Promise<{ size: number; mtimeMs: number; ctimeMs: number; birthtimeMs: number; ino: string } | false>
export function getIno(path: string): Promise<string | null>
export function readTextFile(path: string): Promise<string>
export function getFilePathItemFromFileUpdate(update: PendingFileUpdate): FilePathItem

// server/src/scanner/file-objects.ts — legacy objects/files/LibraryFile.js and AudioFile.js builders (SC1.3, SC1.4); PD3 uses both
/** Legacy `new LibraryFile()` + `await setDataFromPath(path, relPath)` + `toJSON()`, keys in that order (`ino`, `metadata`, `isSupplementary`, `addedAt`, `updatedAt`, `fileType`); a failed stat keeps `FileMetadata`'s defaults, as legacy. SC1.3 */
export function libraryFileFromPath(path: string, relPath: string): Promise<LibraryFileObject>
/** Legacy `new AudioFile()` + `setDataFromProbe(libraryFile, probeData)` + `toJSON()`, keys in that order; `index`, `trackNumFrom*`, `discNumFrom*` keep `new AudioFile()`'s defaults, so callers set them afterwards (AudioFileScanner sets the four track/disc fields, PD3 sets `index = 1`, as `PodcastManager.probeAudioFile`). SC1.4 */
export function audioFileFromProbe(libraryFile: LibraryFileObject, probeData: MediaProbeData): AudioFileObject

// server/src/scanner/audio-file-scanner.ts — legacy AudioFileScanner.js (module singleton → one instance per ScanContext)
export class AudioFileScanner {
  constructor(sc: ScanContext)
  runSmartTrackOrder(libraryItemRelPath: string, audioFiles: AudioFileObject[]): AudioFileObject[]
  executeMediaFileScans(mediaType: 'book' | 'podcast', scanData: LibraryItemScanData, audioLibraryFiles: LibraryFileObject[]): Promise<AudioFileObject[]>
  probeAudioFile(path: string): Promise<Record<string, unknown> | { error: unknown }>   // SH3 rawProbe (MT's ffprobe route may call it)
  setBookMetadataFromAudioMetaTags(bookTitle: string, audioFiles: AudioFileObject[], bookMetadata: BookScanMetadata, log: ScanLog): void
  setPodcastMetadataFromAudioMetaTags(audioFile: AudioFileObject, podcastMetadata: PodcastScanMetadata, log: ScanLog): void
  setPodcastEpisodeMetadataFromAudioMetaTags(episode: EpisodeScanFields, log: ScanLog): void   // PD uses it for downloaded episodes
  getBookChaptersFromAudioFiles(bookTitle: string, audioFiles: AudioFileObject[], log: ScanLog): ChapterObject[]
}

// server/src/scanner/context.ts — what every scanner class takes
export interface ScanContext { ctx: PortContext; audioFiles: AudioFileScanner; books: BookScanner; podcasts: PodcastScanner }
export function createScanContext(ctx: PortContext): ScanContext

// server/src/scanner/book-scanner.ts and podcast-scanner.ts — legacy BookScanner.js / PodcastScanner.js
export interface RescanResult { libraryItem: LibraryItemExpanded; wasUpdated: boolean }
export class BookScanner {
  rescanExistingBookLibraryItem(existing: LibraryItemRow, data: LibraryItemScanData, librarySettings: LibrarySettings, log: ScanLog): Promise<RescanResult>
  scanNewBookLibraryItem(data: LibraryItemScanData, librarySettings: LibrarySettings, log: ScanLog): Promise<LibraryItemExpanded>
  emitAuthorsNumBooksUpdated(libraryId: string, log: ScanLog): Promise<void>
  checkAuthorsRemovedFromBooks(libraryId: string, log: ScanLog): Promise<void>
  checkSeriesRemovedFromBooks(libraryId: string, log: ScanLog): Promise<void>
}
export class PodcastScanner {
  rescanExistingPodcastLibraryItem(existing: LibraryItemRow, data: LibraryItemScanData, librarySettings: LibrarySettings, log: ScanLog): Promise<RescanResult>
  scanNewPodcastLibraryItem(data: LibraryItemScanData, librarySettings: LibrarySettings, log: ScanLog): Promise<LibraryItemExpanded>
}

// server/src/scanner/scan-service.ts (SC2) — the port
export class ScanService implements LibraryScanPort {   // + start()/stop() not needed: no timers; stop() only cancels (SC2.2)
  constructor(ctx: PortContext)
}
```

`BookScanMetadata`, `PodcastScanMetadata`, `EpisodeScanFields` are the plain objects legacy builds (keys in legacy's order), declared in `scanner/types.ts` by SC1.4. `ScanResult` (`NOTHING 0, ADDED 1, UPDATED 2, REMOVED 3, UPTODATE 4`) is in `scanner/types.ts` too; `scanLibraryItem` answers the number, as the port says.

**Parity method used by every SC1 test (in-process oracle):** the test `require`s the legacy module (`legacy/server/...`, built by `npm ci` in `legacy/` as CLAUDE.md says) and runs it on the same input as the port, then `expect(port).toEqual(legacy)`; legacy's `Logger` is silenced. Modules that touch `Database` or `SocketAuthority` (book/podcast scanners) are not run in-process: their parity comes from the contract scan cases (SC2) and from captured legacy rows (below). Legacy's own tests (`legacy/test/server/utils/{scandir,fileUtils}.test.js`, `utils/parsers/*.test.js`, `scanner/BookScanner.test.js`) are ported to `bun test` with their assertions unchanged.

---

## SC1 (worker 1, `modernize/p3-scan-files`)

### Task SC1.1: Text parsers and `metadata.json` parsing

**Files:**
- Create: `server/src/scanner/parsers/{name-string,series-string,opf,nfo,overdrive-markers,abmetadata}.ts`, `server/test/scanner/parsers.test.ts`, `server/test/fixtures/scanner/{book.opf,book-no-title.opf,book.nfo,book-html.nfo,metadata.json,metadata-bad.json,overdrive-tags.json}`, `server/porting/scanner.md`
- Legacy: `utils/parsers/{parseNameString,parseSeriesString,parseOpfMetadata,parseNfoMetadata,parseOverdriveMediaMarkers}.js`, `utils/generators/abmetadataGenerator.js` (`parseJson` only; Plan 2's metadata file writer stays where it is)

**Interfaces:**
- Consumes: `parseFullName`, `nameToLastFirst` (`lib/parse-full-name.ts`), `stripAllTags` (`lib/sanitize.ts`), `xml2js@0.5.0` (legacy `xmlToJSON`: `parseString`, `null` on error, logged `[xmlToJSON] Error`).
- Produces: `parseNameString.parse(nameString): { names: string[] } | null`, `nameToLastFirst` re-exported, `dedupeNames`; `parseSeriesString(s): { name: string; sequence: string | null } | null`; `parseOpfMetadataXML(xml): Promise<OpfMetadata | null>`, `parseOpfMetadataJson(json)`; `parseNfoMetadata(text): NfoMetadata | null`; `parseOverdriveMediaMarkersAsChapters(audioFiles): ChapterObject[] | null`; `parseAbMetadataJson(text, mediaType): Record<string, unknown> | null`. Same key names and order as legacy's results.

- [ ] **Step 1: Write the failing tests.** Port `legacy/test/server/utils/parsers/{parseNameString,parseNfoMetadata,parseOpfMetadata}.test.js` unchanged. Add an oracle table per parser: for each fixture and each string in `NAME_CASES` (`'Smith, John & Doe, Jane'`, `'John Smith, Jane Doe'`, `'Plato'`, `'Le Guin, Ursula K.; Tolkien'`, `''`) and `SERIES_CASES` (`'Series A #1'`, `'Series A #1.5'`, `'Series #'`, `'No Number'`, `'#3'`), `expect(port(x)).toEqual(legacy(x))`. `book-no-title.opf` → legacy's result (no throw); `metadata-bad.json` → `null` and legacy's log text.
- [ ] **Step 2: Run** `cd server && bun test test/scanner/parsers.test.ts` → FAIL (modules missing).
- [ ] **Step 3: Implement** the six modules as line-for-line ports. Create `server/porting/scanner.md` with the header the other area files use.
- [ ] **Step 4: Run** the test → PASS.
- [ ] **Step 5: Commit** `feat(scanner): text metadata parsers`

### Task SC1.2: Ebook and comic metadata, zip and rar readers

**Files:**
- Create: `server/src/lib/node-stream-zip.cjs`, `server/src/lib/node-stream-zip.d.cts`, `server/src/lib/node-stream-zip.LICENSE` (copied from `legacy/server/libs/nodeStreamZip/`, unchanged), `server/src/scanner/parsers/{epub,comic,comic-info,ebook}.ts`, `server/src/scanner/comic-extractors.ts`, `server/test/scanner/ebook.test.ts`, `server/test/fixtures/scanner/build-ebooks.ts` (writes `book.epub`, `comic.cbz`, `comic.cbr` (a stored RAR made once, committed as base64 in the script), `not-a-zip.epub` into a temp dir at test time)
- Modify: `server/package.json`, root `bun.lock` (`node-unrar-js@2.0.2`)
- Legacy: `utils/parsers/{parseEpubMetadata,parseComicMetadata,parseComicInfoMetadata,parseEbookMetadata}.js`, `utils/comicBookExtractors.js` (cbr: `node-unrar-js`; cbz: `StreamZip`; the libarchive extractor is unused by legacy and not ported)

**Interfaces:**
- Produces: `parseEbookMetadata.parse(ebookFile: EBookFileObject): Promise<EbookScanData | null>` and `extractCoverImage(scanData: EbookScanData, outputPath: string): Promise<boolean>`, `EbookScanData` with legacy's keys (`path`, `ebookFormat`, `metadata`, `ebookCoverPath`). `node-stream-zip.cjs` is the zip reader for every Plan 3 area (BN reads backups with it).

- [ ] **Step 1: Two `shared:` commits first, each cherry-picked by the coordinator at once:** `shared: vendor node-stream-zip` (the three lib files; the `.d.cts` declares only what callers use: `StreamZip.async({ file })` with `entries()`, `entryData(name)`, `extract(entry, outPath)`, `close()`), and `shared: deps node-unrar-js@2.0.2` (`cd server && bun add node-unrar-js@2.0.2`, lockfile only). Tell the coordinator BN uses the vendored zip reader instead of adding its own.
- [ ] **Step 2: Write the failing tests** in `ebook.test.ts`: for each built fixture, `parse(...)` deep-equals legacy `parseEbookMetadata.parse(...)`; `extractCoverImage` writes the same bytes as legacy's (compare files); `not-a-zip.epub` → `null` with legacy's log text and no throw; a cbz entry named `../evil.jpg` is never written outside the output dir (legacy's `sanitizeArchivePath`).
- [ ] **Step 3: Run** `cd server && bun test test/scanner/ebook.test.ts` → FAIL.
- [ ] **Step 4: Implement** the parsers and extractors as ports; comic extractors keep legacy's temp dir and cleanup.
- [ ] **Step 5: Run** the test → PASS.
- [ ] **Step 6: Commit** `feat(scanner): ebook and comic metadata`

### Task SC1.3: File discovery, scan data and scan logs

**Files:**
- Create: `server/src/scanner/{scandir,file-utils,file-objects,library-item-scan-data,scan-log,types}.ts` (`file-objects.ts`: `libraryFileFromPath` here, `audioFileFromProbe` in SC1.4), `server/test/scanner/{scandir,file-utils,file-objects,scan-data,scan-log}.test.ts`
- Legacy: `utils/scandir.js`, `utils/fileUtils.js` (`filePathToPOSIX` (identity off Windows), `getFileTimestampsWithIno`, `getIno`, `readTextFile`, `recurseFiles`, `getFilePathItemFromFileUpdate`), `libs/recursiveReaddirAsync`, `objects/files/LibraryFile.js` (`setDataFromPath`), `scanner/{LibraryItemScanData,LibraryScan,ScanLogger}.js`

**Interfaces:**
- Consumes: `shouldIgnoreFile(path: string): string | null` from `server/src/lib/file-ignore.ts` (WC2 step 1's `shared:` commit; `recurseFiles` uses it). Not ported a second time: if the coordinator has cherry-picked WC2's commit, `git merge feat/modernize-stack` and use it; if SC1.3 starts first, create `lib/file-ignore.ts` exactly as WC2's Interfaces block (`shouldIgnoreFile`, `getFileMTimeMs`, test `server/test/lib/file-ignore.test.ts` as WC2 step 2) in a `shared: file-ignore` commit and tell the coordinator, so WC2 skips it.
- Produces: the `scandir.ts`, `file-utils.ts`, `scan-log.ts`, `library-item-scan-data.ts` blocks above.

- [ ] **Step 1: Write the failing tests.** Port `legacy/test/server/utils/{scandir,fileUtils}.test.js` unchanged. Oracle tests on a temp tree built in the test (`Book A/10.mp3`, `Book A/2.mp3`, `Book A/01.mp3` created in that order, `Book A/cover.jpg`, `Book A/metadata.opf`, `.hidden/x.mp3`, `@eaDir/y.mp3`, `Single.m4b`, a `.ignore` folder): `recurseFiles` equals legacy's (order included); `groupFileItemsIntoLibraryItemDirs` and `getDataFromMediaDir` equal legacy's for both media types; `buildLibraryFile` and `libraryFileFromPath(path, relPath)` equal legacy `LibraryFile.setDataFromPath(...).toJSON()` with inodes (`JSON.stringify` equal, so key order is pinned), and for a missing path too. `checkLibraryItemData` on a row from `contract/fixtures/data/config/absdatabase.sqlite` (`Book 1`) after renaming `02.mp3` and touching `01.mp3`: same `hasChanges`, `libraryFilesAdded/Removed/Modified` and updated row fields as legacy given the same old JSON. `LibraryScan.saveLog` writes `logs/scans/<YYYY-MM-DD>_<id>.txt` with one JSON line per log as legacy.
- [ ] **Step 2: Run** `cd server && bun test test/scanner` → FAIL on the new files.
- [ ] **Step 3: Implement** the modules. `recurseFiles` sorts each directory listing with `Buffer.compare` (Global Constraints). `checkLibraryItemData` takes the Drizzle row (JSON columns already parsed by the schema) and mutates it in place as legacy does with the Sequelize instance; the caller saves it.
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(scanner): file discovery and scan data`

### Task SC1.4: Audio file scanner

**Files:**
- Create: `server/src/scanner/{audio-file-scanner,context}.ts`, `server/test/scanner/audio-file-scanner.test.ts`
- Modify: `server/src/scanner/file-objects.ts` (`audioFileFromProbe`), `server/test/scanner/file-objects.test.ts`
- Modify: `server/src/scanner/types.ts` (`BookScanMetadata`, `PodcastScanMetadata`, `EpisodeScanFields`, `ScanResult`)
- Legacy: `scanner/AudioFileScanner.js`, `objects/files/AudioFile.js` (as used)

**Interfaces:**
- Consumes: SH3 `probe(runner, file)` / `rawProbe` and `MediaProbeData`; `ctx.deps().media`; SC1.1 parsers; `sanitize` (`lib/sanitize.ts`, description and subtitle tags, `AudioFileScanner.js:465`).
- Produces: the `AudioFileScanner` and `ScanContext` blocks above. `createScanContext` wires `books` / `podcasts` lazily (SC1.6/SC1.7 fill them; until then accessing them throws `Error('not wired')`).

- [ ] **Step 1: Write the failing tests.** Oracle: `runSmartTrackOrder`, `getTrackAndDiscNumberFromFilename`, `setBookMetadataFromAudioMetaTags`, `setPodcastMetadataFromAudioMetaTags`, `setPodcastEpisodeMetadataFromAudioMetaTags`, `getBookChaptersFromAudioFiles`, `parseGenresString` equal legacy's for: the probed SH3 fixtures (`tiny.mp3`, `tiny-chapters.m4b`) and the contract media (`Book 1/01.mp3`, `02.mp3`, `Book Solo/book.m4b`, `Fixture Podcast/ep1.mp3`); track sets `[10, 2, 1]`, `[1, 1, 2]` (dupes), disc-only numbers, no numbers; a `comment` tag `<p onclick="x">Hi<script>bad()</script></p>` → legacy's sanitized text; overdrive markers from `overdrive-tags.json`. `executeMediaFileScans` on `Book 1` → same `AudioFileObject[]` as legacy's (probe run twice, once per side). `file-objects.test.ts`: `audioFileFromProbe(lf, await probe(runner, f))` is `JSON.stringify`-equal to legacy `new AudioFile(); setDataFromProbe(lf, await prober.probe(f)); toJSON()` for `tiny.mp3`, `tiny-chapters.m4b` and `Fixture Podcast/ep1.mp3`.
- [ ] **Step 2: Run** `cd server && bun test test/scanner/audio-file-scanner.test.ts` → FAIL.
- [ ] **Step 3: Implement**, probing through SH3 only (no other ffprobe path).
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(scanner): audio file scanner`

### Task SC1.5: Book metadata sources and description cleaning

**Files:**
- Create: `server/src/scanner/{metadata-files,book-metadata}.ts`, `server/test/scanner/book-metadata.test.ts`
- Legacy: `scanner/{AbsMetadataFileScanner,OpfFileScanner,NfoFileScanner}.js`, `BookScanner.js:707-880` (`getBookMetadataFromScanData`, `BookMetadataSourceHandler`: `folderStructure`, `audioMetatags`, `nfoFile`, `txtFiles`, `opfFile`, `absMetadata`, `metadataPrecedence` default from `libraryModel.defaultMetadataPrecedence`)

**Interfaces:**
- Produces: `getBookMetadataFromScanData(sc: ScanContext, audioFiles: AudioFileObject[], ebookScanData: EbookScanData | null, data: LibraryItemScanData, log: ScanLog, librarySettings: LibrarySettings, existingLibraryItemId?: string | null): Promise<BookScanMetadata>`; `scanPodcastMetadataFile(log, data, podcastMetadata, existingLibraryItemId?)` (SC1.7 uses it).

- [ ] **Step 1: Write the failing tests.** `BookMetadataSourceHandler` per source equals legacy's run on the same scan data (precedence orders: the default, `['absMetadata','opfFile','folderStructure']`, a reversed one). Carried from Plan 4: a `desc.txt`, an OPF `dc:description` and a `metadata.json` `description`, each holding `<img src=x onerror=alert(1)><a href="javascript:x">l</a><b>ok</b>`, end as legacy's `htmlSanitizer.sanitize` output in `bookMetadata.description` (`BookScanner.js:750`). Port `legacy/test/server/scanner/BookScanner.test.js` (the parts that do not need `Database`).
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement.** `readTextFile` errors are logged and the source skipped, as legacy.
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(scanner): book metadata sources`

### Task SC1.6: Book scanner (DB writes, covers, authors and series)

**Files:**
- Create: `server/src/scanner/{book-scanner,covers,authors-series}.ts`, `server/test/scanner/book-scanner.test.ts`, `server/test/fixtures/scanner/capture-legacy-scan.ts` (+ its output `legacy-scan-books.json`)
- Legacy: `BookScanner.js` (rest), `CoverManager.js:225-298` (`saveEmbeddedCoverArt`, `saveEbookCoverArt`)

**Interfaces:**
- Consumes: `ctx.ports().realtime.emitter` (`author_added`, `authors_num_books_updated`, `author_removed`, `series_removed`), `ctx.deps().areas.metadata.bookFinder.findCovers` and `ctx.deps().areas.items.covers.downloadCoverFromUrlNew` (`searchForCover`, when `scannerFindCovers`), `ctx.deps().areas.items.cache.purgeCoverCache`, `ctx.deps().feeds.closeFeedsForEntityIds` (series removed, `BookScanner.js:1058`), `ctx.filterData` (`getAuthorIdByName`, `getSeriesIdByName`, `add*ToFilterData`, `remove*FromFilterData`), `ctx.deps().media.extractCoverArt` (P3-R3), SC1.2 `extractCoverImage`, `getTitleIgnorePrefix` / `getTitlePrefixAtEnd` (`lib/sorting.ts`), `areEquivalent` (`lib/equivalence.ts`).
- Produces: the `BookScanner` block above; `saveEmbeddedCoverArt(sc, audioFiles, libraryItemId, libraryItemPath): Promise<string | null>`, `saveEbookCoverArt(sc, ebookScanData, libraryItemId, libraryItemPath): Promise<string | null>`.

- [ ] **Step 1: Capture the oracle.** `capture-legacy-scan.ts` (run by hand, like `capture-legacy-items.ts`): starts legacy through `contract/src/servers.ts` on a copy of the contract fixture, creates a book library on a copy of `contract/fixtures/media/books`, scans it, and writes the `libraryItems`, `books`, `authors`, `series`, `bookAuthors`, `bookSeries` rows and the socket events it saw, with ids, inodes, `ctimeMs`, `birthtimeMs` and timestamps replaced by placeholders. Commit the JSON with the command in a header comment.
- [ ] **Step 2: Write the failing tests** (`buildDeps` with recording ports and a temp copy of the fixture DB and media): `scanNewBookLibraryItem` for each fixture folder yields rows equal to the capture (same placeholders applied); events recorded in the same order; `rescanExistingBookLibraryItem` after removing `02.mp3` → `wasUpdated`, one audio file, chapters as legacy; after renaming an author in `metadata.json` → the old author ends in `authorsRemovedFromBooks`, `checkAuthorsRemovedFromBooks` deletes it and emits `author_removed` `{ id, libraryId }`; `saveEmbeddedCoverArt` writes `cover.jpg` from `tiny-chapters.m4b` and bails (`null`, legacy's warn) if one exists; `storeCoverWithItem` on/off picks the item folder or `<metadata>/items/<id>`.
- [ ] **Step 3: Run** → FAIL.
- [ ] **Step 4: Implement.** One transaction per `scanNew…` (the item, book, links, new authors and series); events after commit. `saveMetadataFile` is the scanner's own port of `BookScanner.saveMetadataFile` (it works on the unsaved item and logs to the scan log), not `LibraryItemService.saveMetadataFile`.
- [ ] **Step 5: Run** → PASS.
- [ ] **Step 6: Commit** `feat(scanner): book scanner`

### Task SC1.7: Podcast scanner

**Files:**
- Create: `server/src/scanner/podcast-scanner.ts`, `server/test/scanner/podcast-scanner.test.ts`
- Modify: `server/test/fixtures/scanner/capture-legacy-scan.ts` (adds the podcast library; output `legacy-scan-podcasts.json`)
- Legacy: `scanner/PodcastScanner.js`

**Interfaces:**
- Consumes: `removeMediaItemsFromPlaylists` (`services/playlist-core.ts`), media progress removal as `PodcastScanner.js:80-90` (direct delete on `mediaProgresses`, as legacy's `destroy`), `saveEmbeddedCoverArt` (SC1.6), `scanPodcastMetadataFile` (SC1.5), `sanitize`.
- Produces: the `PodcastScanner` block above.

- [ ] **Step 1: Write the failing tests:** new podcast from `Fixture Podcast` equals the capture; removing `ep2.mp3` then rescanning removes the episode, its playlist entries and progress rows as legacy; Carried from Plan 4: a podcast `metadata.json` description and an episode `comment` tag with `<script>` / `onerror` are stored as legacy's `sanitize` output (`PodcastScanner.js:413`, `AudioFileScanner.js:465`).
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** → PASS. Then `cd server && bun test`, `bunx tsc --noEmit -p server` → clean; push `modernize/p3-scan-files`; report to the coordinator (SC1 done, the two `shared:` commits named).
- [ ] **Step 5: Commit** `feat(scanner): podcast scanner`

---

## SC2 (worker 2, `modernize/p3-scan-library`, after SC1 merges)

### Task SC2.1: Single-item scan and the scan port

**Files:**
- Create: `server/src/scanner/{library-item-scanner,scan-service}.ts`, `server/test/scanner/library-item-scanner.test.ts`, `contract/cases/p3-scanner-items.ts`
- Modify: `server/src/ports/real.ts` (the `scan:` line only), `contract/cases/pending/plan3/items.ts` (remove the two scan cases), `contract/src/types.ts`, `contract/src/run.ts`, `contract/README.md`, `contract/test/*` (the `shared:` commit in Step 1)
- Legacy: `scanner/LibraryItemScanner.js`

**Interfaces:**
- Consumes: SC1 (all), SH1 `PortContext`.
- Produces: `ScanService` with `scanLibraryItem(id): Promise<number>` (legacy `scanLibraryItem(libraryItemId, updateLibraryItemDetails = null)`; the watcher path in SC2.3 passes the details through an internal method `scanLibraryItemWithDetails(id, details)`), `LibraryItemScanner.scanPotentialNewLibraryItem(path, library, folder, isSingleMediaItem)`, `getLibraryItemScanData(...)`, `finalizeAuthorsAndSeriesFromScan(libraryId, log)`. Other members answer as the no-op port until SC2.2.
- Produces (`contract`, `shared:` commit): `ContractCase.dbMasks?: Record<string, string[]>` and the same on `SocketCase`: table name → regex sources applied to that table's string column values on both sides before comparing (`<MASKED>`), reason comment per entry, as `bodyMasks`.

- [ ] **Step 1: `shared:` commit `shared: contract dbMasks`.** Reason: each isolated server scans its own copy of the media, so inodes, `ctimeMs` and `birthtimeMs` inside `libraryFiles` / `audioFiles` / `ebookFile` JSON differ by construction and `allow` can only drop the whole column. Test in `contract/test/`: a masked `"ino":"\d+"` difference in a JSON text column is no diff; an unmasked one still is. README: one bullet under the case options.
- [ ] **Step 2: Write the failing tests.** `library-item-scanner.test.ts`: `scanLibraryItem` of an unknown id → `0` and legacy's error log; of `Book Solo` unchanged → `4` (UPTODATE); after touching `book.m4b` → `2`, `item_updated` emitted with `libraryItemToOldJSONExpanded`, authors finalized. Move the two cases `items: scan Book Solo as admin` and `items: batch scan as admin` into `contract/cases/p3-scanner-items.ts` with `dbMasks` for `libraryItems` and `books` (`"ino":"\d+"`, `"ctimeMs":[\d.]+`, `"birthtimeMs":[\d.]+`) and `allow` for the `ino`, `ctime`, `birthtime`, `updatedAt`, `lastScan` columns (reason comments). The batch scan answers 200 before it scans: make it a socket case in `contract/sockets/scanner.ts` instead (`http` step, then `waitFor: 'item_updated'` twice, `dbTables`), and keep the HTTP case only for the status.
- [ ] **Step 3: Run** `cd server && bun test test/scanner/library-item-scanner.test.ts` → FAIL; `bun contract/src/run.ts --case "items: scan"` → diffs.
- [ ] **Step 4: Implement**; in `ports/real.ts` replace only the `scan:` line with `new ScanService(ctx)`.
- [ ] **Step 5: Run** both → PASS / no diffs.
- [ ] **Step 6: Commit** `feat(scanner): single item scan and scan port`

### Task SC2.2: Library scan, cancel, match-all bookkeeping

**Files:**
- Create: `server/src/scanner/library-scanner.ts`, `server/test/scanner/library-scanner.test.ts`, `contract/cases/p3-scanner-libraries.ts`
- Modify: `server/src/scanner/scan-service.ts`, `contract/sockets/scanner.ts`, `contract/cases/pending/plan3/libraries.ts` (removed: both cases move), `server/porting/scanner.md`
- Legacy: `LibraryScanner.js:19-378` (`isLibraryScanning`, `setCancelLibraryScan`, `scan`, `scanLibrary`, `shouldCancelScan`, `scanFolder`), `Scanner.js:497-570` (the scanning bookkeeping A7 already calls)

**Interfaces:**
- Consumes: `ctx.ports().tasks.createAndAddTask` / `taskFinished` (SH1; title `{ text: 'Scanning "<name>" library', key: 'MessageTaskScanningLibrary', subs: [name] }`, data `{ libraryId, libraryName, libraryMediaType }`, finished texts `Task canceled by user` / `MessageTaskCanceledByUser`, failed `Failed` / `MessageTaskFailed`), `ctx.ports().realtime.libraryItemsEmitter('items_updated' | 'items_added', items)` in chunks of 10, library filter data load (`services/queries/library-filters.ts`, as `libraryFilters.getFilterData`), `version.ts` (`lastScanVersion`).
- Produces: `ScanService.scan(library, forceRescan)`, `isScanning`, `setCancelLibraryScan`, `addScanning`, `isScanCanceled`, `removeScanning` (A7.3 (5)), `stop()`: sets cancel for every scanning library (called by nobody in SH4's slots today; the index's Review Focus asks scans to stop on SIGTERM, so SC2.2 asks the coordinator to add `scan` to `stopBackground` in task C, see "For the index" below).

- [ ] **Step 1: Write the failing tests** (`library-scanner.test.ts`, recording ports): scan of a library with no folders → warn, no task; second `scan` while scanning → `[LibraryScanner] Already scanning <id>`, nothing else; a book library whose `metadataPrecedence` differs from `extraData.lastScanMetadataPrecedence` → forced rescan; 23 new items → `items_added` with 10, 10, 3; 12 updated → `items_updated` with 10, 2; a missing item → `isMissing` set, `items_updated`; cancel after the 3rd new item (`setCancelLibraryScan` from an `onEvent` hook) → no 4th item, task finished with the cancel text, `lastScan` unchanged, `isScanning` false; a throw inside an item → task failed `Failed`, log names the item (`failureItem`); `setCancelLibraryScan` of a library not scanning does nothing; match-all bookkeeping: `addScanning(id)` → `isScanning(id)` true; `isScanCanceled` after `setCancelLibraryScan`; `removeScanning` clears both. Scan log file written once per scan.
- [ ] **Step 2: Contract and socket cases.** Move `libraries: scan as admin` and `libraries: scan as root, force` into `contract/cases/p3-scanner-libraries.ts` (status only: the route answers 200 first). Socket cases in `contract/sockets/scanner.ts`: `sockets: library scan emits task and item events` (admin connected; `setup`: `POST /api/libraries` named `Scan Fixture` with folder `{{media}}/books`; `http`: `POST /api/libraries/{{setup.0.id}}/scan`; `waitFor: 'task_finished'`; `dbTables: ['libraryItems', 'books', 'authors', 'series', 'bookAuthors', 'bookSeries']` with the SC2.1 masks and `allow` for ids generated per server); the same for a podcast library; `sockets: forced rescan of the fixture books library` (`?force=1`, `waitFor: 'task_finished'`). If SH5 left `tasks: match-all emits task_started and task_finished` to SC2, it goes here too.
- [ ] **Step 3: Run** `cd server && bun test test/scanner/library-scanner.test.ts` → FAIL; `bun contract/src/run.ts --case "sockets: library scan"` → diffs.
- [ ] **Step 4: Implement.** `scanLibrary` awaits `Bun.sleep(0)` between items so HTTP requests are served during a long scan (legacy yields at each `await` on Sequelize; Bun's `bun:sqlite` is synchronous). Row in `server/porting/scanner.md`: legacy emits no `scan_complete` event; the end of a scan is `task_finished`.
- [ ] **Step 5: Run** both → PASS / no diffs.
- [ ] **Step 6: Commit** `feat(scanner): library scan and cancel`

### Task SC2.3: Watcher batches (`scanFilesChanged`)

**Files:**
- Create: `server/src/scanner/files-changed.ts`, `server/test/scanner/files-changed.test.ts`
- Modify: `server/src/scanner/scan-service.ts`, `contract/sockets/scanner.ts`
- Legacy: `LibraryScanner.js:380-734` (`scanFilesChanged`, its queue `pendingFileUpdatesToScan`, `getFileUpdatesGrouped`, `scanFolderUpdates`, the inode match helpers)

**Interfaces:**
- Consumes: `PendingFileUpdate`, `TaskHandle` (SH1), `ctx.ports().watcher` (none: legacy's scanner does not call the watcher), `getFilePathItemFromFileUpdate` (SC1.3).
- Produces: `ScanService.scanFilesChanged(updates, task)` (P3-R1): finishes `task` as legacy (`setFinished` with the added/updated/removed counts text and key legacy uses), queues a batch that arrives while one runs and runs it after.

- [ ] **Step 1: Write the failing tests:** a batch adding `New Book/01.mp3` to the fixture books folder → `item_added` with the new item, task finished with legacy's text; a batch renaming `Book Solo` to `Book Solo 2` (same inode) → the same row updated (`ItemToItemInoMatch`), `item_updated`; a single file `Loose.m4b` turned into `Loose/Loose.m4b` → `ItemToFileInoMatch` keeps the row; deleting every file of an item → `isMissing`; two batches sent together → the second waits and runs after the first (order of `item_added` events); an empty batch → returns at once, the task untouched (legacy returns before finishing it: port as is, row in porting file).
- [ ] **Step 2: Socket case** `sockets: watcher batch adds an item` (`contract/sockets/scanner.ts`): admin connected; `http` step `POST /api/upload` (multipart, books library and folder, one file `Watched/book.epub` with `content: 'not a zip'`, so no real media is needed: both servers add an ebook-only item whose epub parse failed); `waitFor: 'item_added'` with `timeoutMs: 15000` (the watcher's batch delay); `dbTables` and masks as SC2.2. First check that the fixture's `scannerDisableWatcher` is off and that legacy's upload route does not scan the item itself (then the event comes from the upload, and the case proves nothing about the watcher: drop it and say so in the report). If WC has not merged, the case goes to `contract/cases/pending/plan3/scanner-needs-watcher.ts` (index rule) and task C registers it.
- [ ] **Step 3: Run** `cd server && bun test test/scanner/files-changed.test.ts` → FAIL.
- [ ] **Step 4: Implement.**
- [ ] **Step 5: Run** → PASS; full gates; push; report to the coordinator.
- [ ] **Step 6: Commit** `feat(scanner): watcher file batches`

---

## For the index (the scanner planner cannot edit it)

- The index's Review Focus line on large scans names a `scan_complete` payload; legacy emits no such event (`grep -rn scan_complete legacy/server` → nothing). The end of a scan is `task_finished` (SH1). SC2.2 records it in `server/porting/scanner.md`.
- `BackgroundServices` (SH4) has no `scan` slot, so a running scan is not canceled on SIGTERM. `ScanService.stop()` exists (SC2.2); task C or SH4 should call it in `stopBackground` before `binaries`.
- Zip reading: SC1.2 vendors legacy's `nodeStreamZip` as `server/src/lib/node-stream-zip.cjs` in a `shared:` commit, because the scanner (epub, cbz) needs it before BN runs. The index gives zip to BN; BN should reuse this file (backup reading) and pin only what writing needs (Plan 2's `http/zip.ts` already writes zips).
- `contract/src/**` is SH5's; SC2.1 adds `dbMasks` in a `shared:` commit (reason in the task).

## Self-review

- Coverage: every legacy file in the SC row has a task (`LibraryScan`/`ScanLogger`/`LibraryItemScanData` SC1.3; parsers SC1.1–1.2; `AudioFileScanner` SC1.4; metadata file scanners SC1.5; `BookScanner` + `CoverManager` save* SC1.6; `PodcastScanner` SC1.7; `LibraryItemScanner` SC2.1; `LibraryScanner` SC2.2–2.3; `Scanner.js` quick match is A7's and its scanning bookkeeping is SC2.2). Carried items: HTML cleaning (SC1.4, SC1.5, SC1.7), A7.3 (5) members (SC2.2), pending cases (SC2.1, SC2.2), `matchLibraryItems` stays A7's and reaches the scanner only through the port members.
- Types: `ScanLog`, `LibraryItemScanData`, `RescanResult`, `ScanContext` names are used the same way in SC1 and SC2.
- Proportion: no bodies; each step names the oracle and the cases.
